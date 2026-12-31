import { describe, expect, test } from "bun:test";
import { randomInt } from "node:crypto";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { fillHidden, markHidden, maskForReader } from "./secret-mask.ts";
import { checkedWith } from "./secret-mask-aside.ts";

const number = () => String(randomInt(1000, 10_000));
const rules = companyRules(
  { name: "고객 번호", regex: /C-\d+/g },
  // Finds it by the word before it.
  { name: "내선", regex: /(?<=내선 )\d+/g },
);
const byRules = <T>(run: () => T) => checkedWith({ rules }, run);
const [one, two] = [`C-1${number()}`, `C-2${number()}`];

const marked = (text: string) => byRules(() => markHidden(text));
const filled = async (edited: string, text: string) => {
  const { parts } = await marked(text);
  return byRules(() => fillHidden(edited, text, parts));
};

describe("a text whose hidden parts are marks of their own", () => {
  test("reads as any reader's while no mark is in it twice", async () => {
    const pat = fakeSecret("github-pat");
    const text = `고객 ${one}의 키는 ${pat} 이고 내선 1234`;
    const { shown, parts } = await marked(text);
    expect(shown).toBe(
      "고객 [가린 값: 고객 번호]의 키는 [가린 키: GitHub] 이고 내선 [가린 값: 내선]",
    );
    expect(shown).toBe(await byRules(() => maskForReader(text)));
    expect(parts.map(({ value }) => value === pat)).toEqual([
      false,
      true,
      false,
    ]);
    expect(await marked("가릴 것이 없는 글")).toEqual({
      shown: "가릴 것이 없는 글",
      parts: [],
    });
  });

  test("numbers the marks that would be the same, and any the text itself has", async () => {
    expect((await marked(`고객 ${one} ${two}`)).shown).toBe(
      "고객 [가린 값: 고객 번호 1] [가린 값: 고객 번호 2]",
    );
    expect((await marked(`고객 ${one}, [가린 값: 고객 번호]`)).shown).toBe(
      "고객 [가린 값: 고객 번호 1], [가린 값: 고객 번호]",
    );
    expect(
      (
        await marked(
          `고객 ${one}, [가린 값: 고객 번호], [가린 값: 고객 번호 1]`,
        )
      ).shown,
    ).toBe(
      "고객 [가린 값: 고객 번호 2], [가린 값: 고객 번호], [가린 값: 고객 번호 1]",
    );
  });

  test("gets each value back where its mark was left or moved to", async () => {
    const text = `고객 ${one} 다음 ${two}`;
    expect(
      await filled(
        "먼저 [가린 값: 고객 번호 2], 그리고 [가린 값: 고객 번호 1]",
        text,
      ),
    ).toEqual({
      text: `먼저 ${two}, 그리고 ${one}`,
      lost: [],
      unknown: false,
      bare: [],
    });
    const { shown } = await marked(text);
    expect((await filled(shown, text)).text).toBe(text);
  });

  test("tells the marks that are gone, and one that stands for nothing in it", async () => {
    const text = `고객 ${one} 다음 ${two}`;
    expect(await filled("고객 [가린 값: 고객 번호 1]", text)).toMatchObject({
      lost: ["[가린 값: 고객 번호 2]"],
      unknown: false,
    });
    for (const mark of [
      "[가린 값: 고객 번호 3]",
      "[가린 값]",
      "[Hidden key: GitHub]",
    ]) {
      expect((await filled(`고객 ${mark}`, text)).unknown).toBe(true);
    }
    // The text's own words, which stand for themselves.
    const own = "고객 [가린 값: 고객 번호]";
    expect(await filled(own, own)).toEqual({
      text: own,
      lost: [],
      unknown: false,
      bare: [],
    });
  });

  test("tells a value that the words now around it leave to be seen, all of it or a part", async () => {
    const text = `내선 1${number()} 로 전화`;
    const mark = "[가린 값: 내선]";
    expect((await filled(`내선 ${mark} 로 연락`, text)).bare).toEqual([]);
    expect((await filled(`번호 ${mark} 로 연락`, text)).bare).toEqual([mark]);
    // One of the two places is as it was.
    expect((await filled(`내선 ${mark}, ${mark}`, text)).bare).toEqual([mark]);
    const halves = companyRules({ name: "반", regex: /(?<=앞)ab|ab(?=뒤)/g });
    const whole = "앞abab뒤";
    const { parts } = await checkedWith({ rules: halves }, () =>
      markHidden(whole),
    );
    const { bare } = await checkedWith({ rules: halves }, () =>
      fillHidden(parts.map((part) => part.mark).join(""), whole, [
        {
          ...parts[0],
          start: 0,
          end: 4,
          mark: parts[0]?.mark ?? "",
          value: "abab",
        },
        ...parts.slice(1),
      ]),
    );
    expect(bare).toContain(parts[0]?.mark ?? "");
  });
});

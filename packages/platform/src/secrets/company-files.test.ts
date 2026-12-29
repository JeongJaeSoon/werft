import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { MEDIA_START_BYTES } from "@werft-ai/system";
import { companyRules } from "@werft-ai/testkit/company-rules";
import {
  COMPANY_FILE_MAX_BYTES,
  createCompanyFileCheck,
  shownFileNames,
} from "./company-files.ts";

type Check = Parameters<typeof createCompanyFileCheck>[0];

const staff = { name: "사번", regex: /staff-\d+/g };
const customer = {
  name: "고객 번호",
  regex: /customer-\d+/g,
  blocksPush: false,
};
const rules = companyRules(staff, customer);
const checkBy = (
  of: Awaited<ReturnType<Check["rulesOf"]>>,
  pdfText: Check["pdfText"] = async () => null,
) => createCompanyFileCheck({ rulesOf: async () => of, pdfText });
const checkFile = checkBy(rules);

const unread = () => Promise.reject(new Error("read all the same"));
const file = (content: string | Uint8Array, path = "out/a.txt") => {
  const whole = new Uint8Array(Buffer.from(content));
  return {
    sessionId: "session-1",
    path,
    size: whole.byteLength,
    start: async () => whole,
    bytes: async () => whole,
  };
};
const large = (start: string | Uint8Array, path = "out/a") => ({
  ...file(start, path),
  size: COMPANY_FILE_MAX_BYTES + 1,
  bytes: unread,
});
const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");

describe("a file", () => {
  test("is held for a rule that blocks a push alone, in its name, its folder, its words or a packed part", async () => {
    const held = { found: "secret" as const, rules: ["사번"] };
    expect(await checkFile(file("담당 staff-17"))).toEqual(held);
    expect(await checkFile(file("표", "out/staff-17.txt"))).toEqual(held);
    expect(await checkFile(file("표", "out/staff-17/a.txt"))).toEqual(held);
    expect(await checkFile(file(gzipSync("담당 staff-17")))).toEqual(held);
    expect(await checkFile(file("고객 customer-42"))).toEqual({
      found: "clear",
    });
  });

  test("is not asked for where no rule blocks a push, whatever its form", async () => {
    for (const check of [checkBy(null), checkBy(companyRules(customer))]) {
      for (const size of [1, COMPANY_FILE_MAX_BYTES + 1]) {
        const asked = { ...file("staff-17"), size };
        expect(await check({ ...asked, start: unread, bytes: unread })).toEqual(
          { found: "clear" },
        );
      }
    }
  });

  test("of a form not read, or that the rules do not answer for, is unchecked", async () => {
    const unchecked = { found: "unchecked" as const };
    expect(await checkFile(file("%PDF-1.7"))).toEqual(unchecked);
    expect(await checkFile(file(new Uint8Array([0, 1, 2, 0])))).toEqual(
      unchecked,
    );
    for (const find of [
      async () => [],
      () => Promise.reject(new Error("late")),
    ]) {
      // Rules that do not say whether one blocks a push are asked.
      const check = checkBy({ names: new Set<string>(), find });
      expect(await check(file("표"))).toEqual(unchecked);
    }
  });

  test("that is a PDF is read by its text", async () => {
    const check = checkBy(rules, async () => "담당 staff-17");
    expect(await check(file("%PDF-1.7"))).toEqual({
      found: "secret",
      rules: ["사번"],
    });
    expect(await checkBy(rules, async () => "표")(file("%PDF-1.7"))).toEqual({
      found: "clear",
    });
  });

  test("too large to read is told so, but for a picture, a video or a sound by its start", async () => {
    expect(await checkFile(large("표"))).toEqual({ found: "too_large" });
    expect(await checkFile(large(gzipSync("표")))).toEqual({
      found: "too_large",
    });
    expect(await checkFile(large(PNG))).toEqual({ found: "clear" });
    // Its name is read all the same.
    expect(await checkFile(large(PNG, "out/staff-17.png"))).toEqual({
      found: "secret",
      rules: ["사번"],
    });
  });

  test("is no sound for a text that starts as one, though its start ends inside a letter", async () => {
    const text = Buffer.from(`ID3${"가".repeat(MEDIA_START_BYTES)}`);
    for (let cut = 0; cut < 3; cut += 1) {
      const start = text.subarray(0, MEDIA_START_BYTES - cut);
      expect(await checkFile(large(start))).toEqual({ found: "too_large" });
    }
  });
});

describe("files' names", () => {
  const named = (
    of: Parameters<typeof checkBy>[0],
    ...paths: readonly string[]
  ) => shownFileNames(async () => of, "session-1", paths);

  test("have what a rule that blocks a push finds hidden, over the whole path", async () => {
    expect(
      await named(
        rules,
        "out/표.csv",
        "out/사번 staff-17/표.csv",
        "out/customer-42.csv",
        "out/staff-1-staff-2.csv",
      ),
    ).toEqual([
      { path: "out/표.csv" },
      { path: "out/사번 [가린 값: 사번]/표.csv", held: "secret" },
      { path: "out/customer-42.csv" },
      {
        path: "out/[Hidden value: 사번]-[Hidden value: 사번].csv",
        held: "secret",
      },
    ]);
  });

  test("are as they are where no rule blocks a push", async () => {
    const paths = ["out/staff-17.csv"];
    const asTheyAre = [{ path: "out/staff-17.csv" }];
    expect(await named(null, ...paths)).toEqual(asTheyAre);
    expect(
      await named(
        { names: new Set(), blocksNoPush: true, find: unread },
        ...paths,
      ),
    ).toEqual(asTheyAre);
    expect(await shownFileNames(undefined, "session-1", paths)).toEqual(
      asTheyAre,
    );
  });

  test("are left out whole when they could not be checked", async () => {
    const late = () => Promise.reject(new Error("late"));
    for (const shown of [
      await named({ names: new Set(), find: late }, "out/staff-17.csv"),
      await named({ names: new Set(), find: async () => [] }, "out/staff-17"),
      await shownFileNames(late, "session-1", ["out/staff-17.csv"]),
    ]) {
      expect(shown).toHaveLength(1);
      expect(shown[0]?.held).toBe("unchecked");
      expect(shown[0]?.path).not.toContain("staff");
    }
  });
});

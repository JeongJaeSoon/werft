import { expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { companyRules } from "@werft-ai/testkit/company-rules";
import {
  COMPANY_FILE_MAX_BYTES,
  createCompanyFileCheck,
} from "./company-files.ts";

const rules = companyRules(
  { name: "사번", regex: /staff-\d+/g },
  { name: "고객 번호", regex: /customer-\d+/g, blocksPush: false },
);
const checkFile = createCompanyFileCheck({
  company: { rulesOf: async () => rules },
});
const file = (content: string | Uint8Array, path = "out/a.txt") => {
  const bytes = new Uint8Array(Buffer.from(content));
  return {
    sessionId: "session-1",
    path,
    size: bytes.byteLength,
    bytes: async () => bytes,
  };
};

test("a file is held for a rule that blocks a push alone, in its name, its words or a packed part", async () => {
  expect(await checkFile(file("담당 staff-17"))).toBe("secret");
  expect(await checkFile(file("표", "out/staff-17.txt"))).toBe("secret");
  expect(await checkFile(file(gzipSync("담당 staff-17")))).toBe("secret");
  expect(await checkFile(file("고객 customer-42"))).toBe("clear");
});

test("a PDF, a file too large to read and one the rules do not answer for are unchecked", async () => {
  expect(await checkFile(file("%PDF-1.7"))).toBe("unchecked");
  expect(
    await checkFile({
      ...file("표"),
      size: COMPANY_FILE_MAX_BYTES + 1,
      bytes: () => Promise.reject(new Error("read all the same")),
    }),
  ).toBe("unchecked");
  for (const find of [
    async () => [],
    () => Promise.reject(new Error("late")),
  ]) {
    const check = createCompanyFileCheck({
      company: { rulesOf: async () => ({ names: new Set<string>(), find }) },
    });
    expect(await check(file("표"))).toBe("unchecked");
  }
});

test("without rules of the workspace's own no file is read", async () => {
  const check = createCompanyFileCheck({
    company: { rulesOf: async () => null },
  });
  expect(
    await check({
      ...file("담당 staff-17"),
      bytes: () => Promise.reject(new Error("read all the same")),
    }),
  ).toBe("clear");
});

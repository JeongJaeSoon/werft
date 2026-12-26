import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readablePullRequestText } from "./pull-request-read.ts";

const token = () => `ghp_${randomBytes(18).toString("hex")}`;

test("a token, a key block and a value on the line after its name are hidden", () => {
  const value = randomBytes(12).toString("hex");
  const pem = (edge: string) => `-----${edge} RSA PRIVATE KEY-----`;
  expect(
    readablePullRequestText(
      [
        `use ${token()} here`,
        pem("BEGIN"),
        value,
        pem("END"),
        "Authorization: Bearer",
        value,
        "after",
      ].join("\n"),
    ),
  ).toBe(
    [
      "use [REDACTED] here",
      "[REDACTED]",
      "[REDACTED]",
      "[REDACTED]",
      "Authorization: Bearer",
      "[REDACTED]",
      "after",
    ].join("\n"),
  );
});

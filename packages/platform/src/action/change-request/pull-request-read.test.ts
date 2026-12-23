import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { ForgePullRequestDetail } from "../ports/forge.ts";
import {
  pullRequestReadOf,
  readablePullRequestText,
} from "./pull-request-read.ts";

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

test("a pull request read has its title and body redacted, and says they are outside text", () => {
  const read: ForgePullRequestDetail = {
    number: 7,
    url: "https://github.com/acme/app/pull/7",
    state: "closed",
    head: "fix",
    headSha: "a".repeat(40),
    base: "main",
    mergedAt: "2026-12-14T00:00:00Z",
    closedAt: "2026-12-14T00:00:00Z",
    title: `Rotate ${token()}`,
    body: `Why\n${token()}\nour-own-value`,
    mergeCommitSha: null,
    additions: null,
    deletions: null,
    changedFiles: null,
    commits: null,
  };
  expect(
    pullRequestReadOf(read, (line) =>
      line.replace("our-own-value", "[REDACTED]"),
    ),
  ).toMatchObject({
    state: "merged",
    title: "Rotate [REDACTED]",
    body: "Why\n[REDACTED]\n[REDACTED]",
    untrusted: true,
  });
  expect(
    pullRequestReadOf({ ...read, mergedAt: null }, (line) => line).state,
  ).toBe("closed");
});

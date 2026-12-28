import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { sanitizeText, WIRE_VALUES } from "@werft-ai/system";
import { fakeSecret, unsaid } from "@werft-ai/testkit/secret-shapes";
import {
  cleanBody,
  cleanTitle,
  neutralizeReferences,
  PULL_REQUEST_TITLE_MAX,
} from "./pull-request-text.ts";

const ZWSP = "​";
const keep = (line: string) => line;

describe("pull request text", () => {
  test("breaks mentions, team mentions and mentions at the start of a line", () => {
    expect(neutralizeReferences("@octocat cc @acme/reviewers, thanks")).toBe(
      `@${ZWSP}octocat cc @${ZWSP}acme/reviewers, thanks`,
    );
    expect(neutralizeReferences("mail dev@example.com")).toBe(
      "mail dev@example.com",
    );
    // An unclosed backtick is plain text on GitHub, so the mention is live.
    expect(neutralizeReferences("see `@octocat")).toBe(`see \`@${ZWSP}octocat`);
  });

  test("breaks cross-repository references and closing keywords before one, and not those of its own issues", () => {
    for (const [given, expected] of [
      ["Closes #12", "Closes #12"],
      ["fixes: #3", "fixes: #3"],
      ["RESOLVED acme/app#7", `R${ZWSP}ESOLVED acme/app#${ZWSP}7`],
      [
        "close https://github.com/acme/app/issues/1",
        `c${ZWSP}lose https://github.com/acme/app/issues/1`,
      ],
      ["see other/repo#44", `see other/repo#${ZWSP}44`],
    ] as const) {
      expect(neutralizeReferences(given)).toBe(expected);
    }
    expect(neutralizeReferences("this fixes the build")).toBe(
      "this fixes the build",
    );
  });

  test("breaks HTML comments so nothing in the body is hidden or looks like a platform marker", () => {
    expect(neutralizeReferences("<!-- werft:s:status -->")).toBe(
      `<!${ZWSP}-- werft:s:status -->`,
    );
  });

  test("redacts line by line and cuts to the limit with a marker", () => {
    const redact = (line: string) => (/ghp_/.test(line) ? "[REDACTED]" : line);
    expect(cleanBody("ok\nuse ghp_abc123\nbye", 1000, redact)).toBe(
      "ok\n[REDACTED]\nbye",
    );
    const long = cleanBody("x".repeat(500), 100, keep);
    expect(long).toHaveLength(100);
    expect(long.endsWith("…(truncated)")).toBe(true);
    const emoji = cleanBody(`${"a".repeat(84)}${"😀".repeat(20)}`, 100, keep);
    expect(emoji.length).toBeLessThanOrEqual(100);
    expect(emoji).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  test("hides fine-grained PATs and Slack tokens by the shared shapes, whatever the redactor, and private key blocks whole", () => {
    const pat = fakeSecret("github-fine-grained-pat");
    const slack = fakeSecret("slack-bot-token");
    const key = fakeSecret("private-key").trimEnd().split("\n");
    const begin = key[0] ?? "";
    const body = [
      "before",
      `token ${pat}`,
      `slack ${slack}`,
      begin,
      key[1],
      key.at(-1),
      "after",
    ].join("\n");
    const cleaned = cleanBody(body, 1000, keep);
    for (const value of [pat, slack, key[1] ?? ""]) {
      expect(cleaned.includes(value)).toBe(false);
    }
    expect(cleaned).toBe(
      [
        "before",
        "token [REDACTED]",
        "slack [REDACTED]",
        "[REDACTED]",
        "[REDACTED]",
        "[REDACTED]",
        "after",
      ].join("\n"),
    );
    expect(unsaid(cleanTitle(`Fix ${pat}`, keep), pat)).toBe("Fix [REDACTED]");
    expect(cleanTitle(`Fix ${begin}`, keep)).toBe("[REDACTED]");
  });

  test("hides an API key and a trace id in either shape, in a body and a title", () => {
    const { apiKey, egressTraceId } = WIRE_VALUES;
    const shown = [apiKey, egressTraceId]
      .flatMap(({ prefix, reads }) => [prefix, ...reads])
      .flatMap((start) => {
        const said = `with ${start}${randomBytes(32).toString("base64url")} now`;
        return [cleanBody(said, 200, keep), cleanTitle(said, keep)];
      });
    expect(shown).toEqual(Array(8).fill("with [REDACTED] now"));
  });

  test("a short word that only starts like a classic token stays in a log line, a body and a title", () => {
    const word = "ghp_abc123";
    expect(sanitizeText(`use ${word} here`)).toBe(`use ${word} here`);
    expect(cleanBody(`ok\nuse ${word}\nbye`, 1000, keep)).toBe(
      `ok\nuse ${word}\nbye`,
    );
    expect(cleanTitle(`Fix ${word}`, keep)).toBe(`Fix ${word}`);
  });

  test("a title is one line, cleaned, at most 256 characters", () => {
    expect(cleanTitle("Fix\n  for @someone\tCloses #1", keep)).toBe(
      `Fix for @${ZWSP}someone Closes #1`,
    );
    expect(cleanTitle("t".repeat(400), keep)).toHaveLength(
      PULL_REQUEST_TITLE_MAX,
    );
  });
});

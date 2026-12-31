import { describe, expect, test } from "bun:test";
import {
  fakeBytes,
  fakeSecret,
  fakeWerftToken,
  unsaid,
  workFor,
} from "@werft-ai/testkit/secret-shapes";
import { REDACTED } from "./redaction.ts";
import {
  INLINE_LIMIT_MS,
  inOneLimit,
  SecretFilterError,
} from "./secret-filter.ts";
import {
  hiddenValueIn,
  maskAnswer,
  maskForReader,
  maskOrWithhold,
  showsHidden,
  withheldTextFor,
} from "./secret-mask.ts";

const pat = fakeSecret("github-pat");
const password = fakeSecret("strong-password");
const word = fakeBytes("a word", 24).toString("base64url");
// Past the size the filter takes, so it answers with an error of its own.
const UNCHECKABLE = "a ".repeat(17 * 1024 * 1024);

const read = (
  secret: string,
  text: string,
  language?: Parameters<typeof maskForReader>[1],
) => unsaid(maskForReader(text, language), secret);

describe("what a person reads in place of a secret", () => {
  test.each([
    ["ko", "[가린 키: GitHub]", "[가린 값]", "[가린 키: 개인 키]"],
    [
      "en",
      "[Hidden key: GitHub]",
      "[Hidden value]",
      "[Hidden key: private key]",
    ],
    ["ja", "[伏せたキー: GitHub]", "[伏せた値]", "[伏せたキー: 秘密鍵]"],
  ] as const)("is in %s when asked for", (language, key, value, privateKey) => {
    expect(read(pat, `a ${pat} b`, language)).toBe(`a ${key} b`);
    expect(read(password, `DB_PASSWORD=${password}`, language)).toBe(
      `DB_PASSWORD=${value}`,
    );
    const block = fakeSecret("private-key");
    expect(read(block, block, language)).toBe(privateKey);
  });

  test("is in the language of the text, or of the text around it", () => {
    expect(read(pat, `키는 ${pat}입니다`)).toBe("키는 [가린 키: GitHub]입니다");
    expect(read(pat, `鍵は${pat}です`)).toBe("鍵は[伏せたキー: GitHub]です");
    expect(read(pat, `the key is ${pat}`)).toBe(
      "the key is [Hidden key: GitHub]",
    );
    const fields = { note: "저장소에 올렸습니다", command: `echo ${pat}` };
    expect(
      JSON.parse(unsaid(JSON.stringify(maskForReader(fields)), pat)),
    ).toEqual({
      note: "저장소에 올렸습니다",
      command: "echo [가린 키: GitHub]",
    });
  });

  test("stands for the mark an agent read and repeats, but not in what a person approves", () => {
    const said: Record<string, string> = {
      [`암호는 ${REDACTED}입니다`]: "암호는 [가린 값]입니다",
      [`it is ${REDACTED} now`]: "it is [Hidden value] now",
      [`それは${REDACTED}です`]: "それは[伏せた値]です",
    };
    for (const [text, shown] of Object.entries(said)) {
      expect(maskAnswer(text)).toBe(shown);
      expect(maskOrWithhold({ text })).toEqual({ text: shown });
      expect(maskForReader(text)).toBe(text);
    }
    expect(read(pat, maskAnswer(`${REDACTED} ${pat}`, "ko"))).toBe(
      "[가린 값] [가린 키: GitHub]",
    );
  });

  test("names whose key it was, and says no more than a value when it cannot", () => {
    for (const [value, kind] of [
      [fakeSecret("aws-access-token"), "AWS"],
      [fakeSecret("slack-bot-token"), "Slack"],
      [fakeSecret("anthropic-api-key"), "Anthropic"],
      [fakeSecret("gcp-api-key"), "Google"],
      [fakeSecret("npm-access-token"), "npm"],
      [fakeSecret("gitlab-pat"), "GitLab"],
      [fakeSecret("jwt"), "JWT"],
      [fakeWerftToken("wec_"), "Werft"],
    ] as const) {
      expect(read(value, `see ${value} here`)).toBe(
        `see [Hidden key: ${kind}] here`,
      );
    }
    expect(read(word, `https://ada:${word}@git.example.com/a`)).toBe(
      "https://ada:[Hidden value]@git.example.com/a",
    );
  });

  test("leaves the particle, the full stop and the brackets that touch the key", () => {
    for (const [before, after] of [
      ["", "를 지우세요"],
      ["", "은"],
      ["「", "」を消す"],
      ["", "。"],
      ["", "."],
      ["", ", and"],
      ["(", ")"],
      ["`", "`"],
      ["**", "**"],
      ["<", "|here>"],
    ]) {
      for (const [secret, kind] of [
        [pat, "GitHub"],
        [fakeSecret("slack-bot-token"), "Slack"],
        [fakeWerftToken("wec_"), "Werft"],
      ] as const) {
        expect(read(secret, `x ${before}${secret}${after}`, "en")).toBe(
          `x ${before}[Hidden key: ${kind}]${after}`,
        );
      }
    }
  });

  test("takes only keys and the values of settings: the rest stays as it was written", () => {
    for (const text of [
      "The token expires in an hour, and the password is asked for again.",
      "비밀번호는 세 번 틀리면 잠깁니다. 토큰을 다시 만드세요.",
      "トークンの有効期限は1時間です。",
      "commit 5f0c2a9e41b7d3860f1e2d3c4b5a69788796a5b4 fixes it",
      `session ${crypto.randomUUID()} on 2026-12-27`,
      "max_tokens: 4096, token_count=12, cache_read_input_tokens: 345",
      "Authorization: Bearer $API_TOKEN",
      "https://git.example.com/ada/repo.git?ref=main#L10",
    ]) {
      expect(maskForReader(text)).toBe(text);
    }
  });

  test("hides the value of a field with a secret name, and not that of a count", () => {
    expect(
      maskForReader(
        {
          max_tokens: "4096",
          token_count: "12",
          access_token: "short",
          "api-key": "short",
          retries: 3,
        },
        "en",
      ),
    ).toEqual({
      max_tokens: "4096",
      token_count: "12",
      access_token: "[Hidden value]",
      "api-key": "[Hidden value]",
      retries: 3,
    });
  });

  test("masked twice is as masked once", () => {
    for (const language of ["ko", "en", "ja"] as const) {
      const once = maskForReader(
        `token: ${word}\nAuthorization: Bearer ${word}\npassword=${password} ${pat}`,
        language,
      );
      expect(maskForReader(once, language)).toBe(once);
      expect(maskForReader(once)).toBe(once);
    }
  });

  test("shows that something is hidden, in any language and by a log's mark", () => {
    for (const language of ["ko", "en", "ja"] as const) {
      expect(showsHidden(maskForReader(`a ${pat}`, language))).toBe(true);
      expect(showsHidden(maskForReader(`password=${password}`, language))).toBe(
        true,
      );
    }
    for (const text of ["비밀", "secret", "秘密"]) {
      expect(showsHidden(withheldTextFor(text))).toBe(true);
      expect(showsHidden(hiddenValueIn(text))).toBe(true);
    }
    expect(showsHidden("[REDACTED]")).toBe(true);
    expect(showsHidden("[Hidden] value of a key")).toBe(false);
  });
});

describe("a text that could not be checked", () => {
  test("is thrown to whoever can try again", () => {
    expect(() => maskForReader({ a: ["fine", UNCHECKABLE] })).toThrow(
      SecretFilterError,
    );
  });

  test("is left out unread once the time for all of the event is spent, a secret in it as well", () => {
    const event = {
      a: "앞의 말 ".repeat(1_000),
      b: `x ${pat}`,
      c: ["그 뒤의 말"],
    };
    const shown = inOneLimit(() => {
      workFor(INLINE_LIMIT_MS);
      return maskOrWithhold(event);
    });
    const withheld = withheldTextFor("말");
    expect(JSON.parse(unsaid(JSON.stringify(shown), pat))).toEqual({
      a: withheld,
      b: withheld,
      c: [withheld],
    });
  });

  test("is none of several short ones: they are read to their end, and a secret in them is hidden", () => {
    const shown = inOneLimit(() => {
      workFor(INLINE_LIMIT_MS);
      return maskAnswer({ a: "the note", b: `x ${pat}`, c: "the end" });
    });
    expect(unsaid(JSON.stringify(shown), pat)).toBe(
      JSON.stringify({
        a: "the note",
        b: "x [Hidden key: GitHub]",
        c: "the end",
      }),
    );
  });

  test("is left out of the event it is part of, and the rest of it stays", () => {
    const event = maskOrWithhold({
      a: "fine",
      b: UNCHECKABLE,
      c: `x ${pat}`,
    });
    expect(event.c.includes(pat)).toBe(false);
    expect(event).toEqual({
      a: "fine",
      b: "[This text is not shown: it could not be checked for secrets]",
      c: "x [Hidden key: GitHub]",
    });
  });
});

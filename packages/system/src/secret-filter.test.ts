import { describe, expect, spyOn, test } from "bun:test";
import { Filter } from "@94soon/secret-filter";
import {
  fakeBytes,
  fakeOfEveryRule,
  fakeRandom,
  fakeSecret,
  fakeWerftToken,
  whileChecksFail,
  whileFinding,
  workFor,
} from "@werft-ai/testkit/secret-shapes";
import {
  type Found,
  findLiterals,
  findSecrets,
  INLINE_LIMIT_MS,
  inOneLimit,
  prepareAllRules,
  replaceSecrets,
  rulePathOf,
  SecretFilterError,
  type SecretUse,
} from "./secret-filter.ts";
import { WERFT_RULES } from "./secret-rules.ts";

const word = (label: string) => fakeRandom(label, 32);
const hexWord = (label: string) => fakeRandom(label, 32, "hex");
const covers = (found: readonly Found[], start: number, end: number) =>
  found.some((item) => item.start <= start && item.end >= end);

const PACKAGE_RULES = fakeOfEveryRule();

describe("the rules of the package", () => {
  // Alone, in the order of the list: a rule switched off fails under its name.
  test.each(PACKAGE_RULES.map((fake) => [fake.name, fake] as const))(
    "%s finds its key, and nothing of that name is found without it",
    (name, { text, path }) => {
      const where = path === undefined ? {} : { path };
      const names = (filter: Filter) =>
        filter.find(text, where).map(({ rule }) => rule);
      expect(names(new Filter(WERFT_RULES))).toContain(name);
      const without = `title = 'x'\n[extend]\nuseDefault = true\ndisabledRules = ['${name}']`;
      expect(names(new Filter([without]))).not.toContain(name);
    },
  );

  test("what goes to a repository is refused for every rule of gitleaks and every key", () => {
    const filter = new Filter();
    const seen = { gitleaks: 0, key: 0, setting: 0, rest: 0 };
    for (const another of [0, 1, 2]) {
      for (const { name, text, path, start, end } of fakeOfEveryRule(another)) {
        const where = path === undefined ? {} : { path };
        const own = filter.find(text, where).find(({ rule }) => rule === name);
        const kind =
          own?.origin === "gitleaks"
            ? "gitleaks"
            : own?.class === "key"
              ? "key"
              : own?.class === "assigned"
                ? "setting"
                : "rest";
        seen[kind] += 1;
        const found = (use: SecretUse) =>
          path === undefined
            ? covers(findSecrets(text, use), start, end)
            : findSecrets(text, use, where).length > 0;
        if (kind !== "rest") {
          expect([name, "file", found("file")]).toEqual([name, "file", true]);
        }
        if (kind === "gitleaks" || kind === "key") {
          expect([name, "code", found("code")]).toEqual([name, "code", true]);
        }
        if (own?.class === "key" && path === undefined) {
          for (const use of ["shapes", "answer", "log"] as const) {
            expect([name, use, found(use)]).toEqual([name, use, true]);
          }
        }
      }
    }
    expect(seen.gitleaks).toBeGreaterThan(600);
    expect(seen.key).toBeGreaterThan(0);
    expect(seen.setting).toBeGreaterThan(0);
  });
});

const long = word("long");
const jsonWord = Buffer.from(
  JSON.stringify({ sub: "ada", iat: 1_700_000_000 }),
).toString("base64url");
const privateKey = fakeSecret("private-key");
const host = "git.example.com/a";

const dashed = (hex: string) =>
  hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
const uuid = (label: string) => dashed(fakeBytes(label, 16).toString("hex"));
/** One of two digits alone, as made by hand or by a counter. */
const plainUuid = (label: string) => {
  const [one = "0"] = fakeBytes(label, 1).toString("hex");
  const other = (Number.parseInt(one, 16) ^ 1).toString(16);
  return dashed(`${one.repeat(31)}${other}`);
};
/** With exactly `count` different digits, at least one of them a letter. */
const uuidOfDigits = (label: string, count: number) => {
  const order = [...fakeBytes(label, 64).toString("hex")];
  const digits = [...new Set(["a", ...order])].slice(0, count).join("");
  return dashed(digits.repeat(32).slice(0, 32));
};

/** For each rule of ours, a text that only it reads. */
const OURS: Record<string, string> = {
  "werft-token": `see ${fakeWerftToken("wec_")}`,
  "werft-mcp-grant": `v1.${jsonWord}.${long}`,
  "vendor-prefix": `E_${fakeSecret("github-pat").slice(0, 24)}`,
  "vendor-length": `E_${fakeSecret("npm-access-token")}`,
  "web-token": `E_${fakeSecret("jwt")}`,
  "private-key-block": privateKey
    .slice(0, privateKey.lastIndexOf("-----END"))
    .trimEnd(),
  "url-token": `https://${long}@${host}`,
  "bracketed-value": `Bearer <${long}>`,
  "bearer-value": `Bearer a#${long}`,
  "header-value": `Authorization: ${long.slice(0, 9)} ${long.slice(9)}`,
  "inline-header": `> sent authorization: ${long} today`,
  "value-after-words": `password: it is now ${long} for all`,
  "named-value": `password=$'${fakeSecret("strong-password")}'`,
  "quoted-header": `curl -H 'X-Api-Key: ${long.slice(0, 9)} ${long.slice(9)}'`,
  "next-line-value": `password:\n  ${long}\n`,
  "log-url-login": `https://ada@${host}`,
  "log-bearer": "Bearer abc",
  "inline-value": `12:password: ${fakeSecret("strong-password")} # old`,
  "generic-described-value": `Passwords (staging): • ${fakeSecret("password")}`,
  "generic-id-value": `creds_id = "${uuid("id")}"`,
};

describe("the rules of Werft", () => {
  const ids = [...WERFT_RULES.matchAll(/^id = '([^']+)'$/gm)].map(
    ([, id]) => id ?? "",
  );

  test("each has a text here that only it reads", () => {
    expect(Object.keys(OURS).sort()).toEqual([...ids].sort());
  });

  test.each(Object.entries(OURS))(
    "%s finds what no other rule does",
    (id, text) => {
      const without = WERFT_RULES.split(/\n\n(?=\[\[)/)
        .filter((block) => !block.includes(`\nid = '${id}'\n`))
        .join("\n\n")
        .replace(`'''${id}''', `, "");
      expect(without.length).toBeLessThan(WERFT_RULES.length);
      const found = (rules: string) =>
        new Filter(rules)
          .find(text)
          // A guess counts for its own rule alone.
          .filter((item) => item.class !== "guess" || item.rule === id);
      const own = found(WERFT_RULES).find(({ rule }) => rule === id);
      if (own === undefined) throw new Error(`${id} found nothing`);
      expect(covers(found(without), own.start, own.end)).toBe(false);
    },
  );
});

describe("a setting in what a tool was given and gave back", () => {
  const lines: Record<string, (name: string, value: string) => string> = {
    grep: (name, value) => `a/b.yml:12:  ${name}: ${value}`,
    diff: (name, value) => `-${name}: x\n+${name}: ${value}`,
    "numbered lines": (name, value) => `     3→${name}: ${value}\n     4→b: 1`,
    comment: (name, value) => `// ${name}: ${value}`,
    log: (name, value) => `10:00:00 INFO ${name}: ${value}`,
    echo: (name, value) => `echo ${name}: ${value} >> a.yml`,
    "a line in a command": (name, value) =>
      `printf "a: b\\n${name}: ${value}\\nc: 1\\n"`,
    "a quoted value in one": (name, value) =>
      `node -e "f('${name}: \\"${value}\\"')"`,
    object: (name, value) => `f({ a: 1, ${name}: '${value}', b: 2 })`,
    "a mapping on one line": (name, value) => `{a: 1, ${name}: ${value}}`,
    list: (name, value) => `- **${name}:** ${value}`,
    sentence: (name, value) => `${name}: ${value} 입니다.`,
  };

  test.each(Object.entries(lines))("is hidden: %s", (what, line) => {
    for (const [at, name] of ["password", "DB_PASSWORD", "api_key"].entries()) {
      for (const value of [
        fakeSecret("strong-password", at),
        word(`${what} ${at}`),
      ]) {
        const text = line(name, value);
        const start = text.lastIndexOf(value);
        const found = findSecrets(text, "answer");
        expect(covers(found, start, start + value.length)).toBe(true);
      }
    }
  });

  test("is left when it is a word, a name in code, a number or a date", () => {
    for (const value of [
      "required",
      "sha256-hashed",
      "clientSecretOf",
      "hashToken(input.token)",
      "options.credential.accessToken,",
      "2026-12-27",
    ]) {
      for (const line of Object.values(lines)) {
        const text = line("password", value);
        const found = findSecrets(text, "answer").filter(
          ({ rule }) => rule === "inline-value",
        );
        expect([text, found]).toEqual([text, []]);
      }
    }
  });
});

describe("a setting in what a person or an agent writes", () => {
  const forms: Record<string, (name: string, value: string) => string> = {
    line: (name, value) => `${name}: ${value}`,
    "in the middle": (name, value) => `Done. ${name}: ${value} is ready.`,
    bold: (name, value) => `**${name}:** ${value}`,
    "a bold name": (name, value) => `**${name}**: ${value}`,
    "a bold value": (name, value) => `${name}: **${value}**`,
    code: (name, value) => `${name}: \`${value}\``,
    "all code": (name, value) => `\`${name}\`: \`${value}\``,
    quoted: (name, value) => `${name}: "${value}"`,
    equals: (name, value) => `${name} = ${value}`,
    "a table": (name, value) => `| ${name}: | ${value} |`,
    "the next line": (name, value) => `${name}:\n${value}\n\nKeep it.`,
    "code on the next line": (name, value) => `${name}:\n\`${value}\`\n`,
    "after an empty line": (name, value) => `${name}:\n\n${value}\n`,
    "a block of code": (name, value) =>
      `${name}:\n\`\`\`\n${value}\n\`\`\`\nKeep it.`,
    "a named block after an empty line": (name, value) =>
      `${name}:\n\n\`\`\`text\n${value}\n\`\`\`\n`,
    "a few words on": (name, value) => `${name}: the new one is ${value}`,
    Korean: (name, value) => `새 ${name}: ${value} 입니다`,
    Japanese: (name, value) => `新しい${name}: ${value} です`,
  };

  test.each(Object.entries(forms))(
    "is hidden, however its name is written: %s",
    (what, form) => {
      for (const name of [
        "API key",
        "Secret access key",
        "private-key",
        "auth token",
        "Client secret",
        "api_key",
        "apiKey",
        "PASSWORD",
        "Cookie",
        "authorization",
      ]) {
        for (const value of [
          hexWord(`${what} ${name}`),
          fakeRandom(`${what} ${name}`, 40),
          fakeRandom(`${what} ${name}`, 40, "letters"),
        ]) {
          const text = form(name, value);
          const start = text.indexOf(value);
          for (const use of ["answer", "log", "file"] as const) {
            const found = findSecrets(text, use);
            const hidden = covers(found, start, start + value.length);
            expect([name, use, hidden]).toEqual([name, use, true]);
          }
        }
      }
    },
  );

  test("all of a header with a scheme or several pairs is hidden", () => {
    for (const [name, value] of [
      ["authorization", `Basic ${word("scheme")}`],
      ["Cookie", `a=${word("one")}; b=${word("two")}`],
    ] as const) {
      const text = `we sent ${name}: ${value} to it`;
      const at = text.indexOf(value);
      const found = findSecrets(text, "answer");
      expect([name, covers(found, at, at + value.length)]).toEqual([
        name,
        true,
      ]);
    }
  });

  test("is left when words, a date, an address or a path of code follow", () => {
    for (const value of [
      "ask the team for one",
      "stored in the settings of the workspace",
      "made on 2026-12-27",
      "https://example.com/docs/keys",
      "see jq -r .items[0].session_id",
    ]) {
      for (const [what, form] of Object.entries(forms)) {
        // One word below a name is taken unless it is plainly a word.
        if (/line|block/.test(what)) continue;
        const text = form("API key", value);
        expect([text, findSecrets(text, "answer")]).toEqual([text, []]);
      }
    }
  });
});

describe("the values that follow a secret name", () => {
  const forms: Record<string, (name: string, values: string[]) => string> = {
    "a list": (name, values) => `${name}:\n- ${values.join("\n- ")}`,
    "a numbered list": (name, values) =>
      `${name}:\n${values.map((value, at) => `${at + 1}. ${value}`).join("\n")}`,
    "a numbered list with brackets": (name, values) =>
      `${name}:\n${values.map((value, at) => `${at + 1}) \`${value}\``).join("\n")}`,
    "a block of code": (name, values) =>
      `${name}:\n\`\`\`\n${values.join("\n")}\n\`\`\`\nKeep them.`,
    commas: (name, values) => `${name}: ${values.join(", ")}`,
    "commas alone": (name, values) => `${name}: ${values.join(",")}`,
    "a word between": (name, values) => `${name}: ${values.join(" or ")}`,
    "a sentence first": (name, values) =>
      `${name}: see below.\n\`\`\`\n${values.join("\n")}\n\`\`\``,
    "a word on a line of its own first": (name, values) =>
      `${name}:\nstaging\n${values.join("\n")}`,
    "a name for each": (name, values) =>
      `${name}:\n${values.map((value, at) => `- region${at}: ${value}`).join("\n")}`,
    "Korean first": (name, values) =>
      `${name}: 아래와 같습니다.\n\n${values.join(" 그리고 ")}`,
    "fields of a form": (name, values) =>
      `${name}=${values.join("&next=")}&region=tokyo`,
  };

  test.each(Object.entries(forms))("are each hidden: %s", (what, form) => {
    for (const name of ["API key", "Secret access key", "token", "password"]) {
      const values = ["one", "two", "three"].map((nth) =>
        hexWord(`${what} ${name} ${nth}`),
      );
      const text = form(name, values);
      for (const use of ["answer", "log"] as const) {
        const found = findSecrets(text, use);
        const hidden = values.map((value) => {
          const start = text.indexOf(value);
          return covers(found, start, start + value.length);
        });
        expect([name, use, hidden]).toEqual([name, use, [true, true, true]]);
      }
    }
  });

  const short = {
    "a word and a digit": fakeSecret("password"),
    "two words and a digit": `${fakeSecret("password", 1).slice(0, 6)}-${fakeSecret("password", 2)}`,
    "with a symbol": fakeSecret("strong-password"),
    digits: String(10_000_000 + fakeBytes("digits", 3).readUIntBE(0, 3)),
  };

  test.each(["a list", "a numbered list", "a numbered list with brackets"])(
    "are hidden with a short password as the first: %s",
    (what) => {
      for (const name of ["API key", "token", "password"]) {
        for (const [kind, first] of Object.entries(short)) {
          const second = hexWord(`${what} ${name}`);
          const text = forms[what]?.(name, [first, second]) ?? "";
          for (const use of ["answer", "log", "file"] as const) {
            const start = text.indexOf(first);
            const found = findSecrets(text, use);
            const hidden = covers(found, start, start + first.length);
            expect([name, kind, use, hidden]).toEqual([name, kind, use, true]);
          }
        }
      }
    },
  );

  test("are left when the list is of sentences or words", () => {
    for (const marker of ["-", "1.", "1)", "12."]) {
      for (const item of [
        "Open the settings page",
        "Create one with `gh auth login`",
        "staging",
      ]) {
        const text = `password:\n${marker} ${item}\n${marker} Save it`;
        expect([text, findSecrets(text, "answer")]).toEqual([text, []]);
      }
    }
  });

  test("a short password right behind a name with a space and `=` is hidden", () => {
    for (const name of ["API key", "Secret access key", "private key"]) {
      for (const [kind, value] of Object.entries(short)) {
        for (const rest of ["", "&region=tokyo", " is ready"]) {
          const start = name.length + 1;
          const found = findSecrets(`${name}=${value}${rest}`, "answer");
          const hidden = covers(found, start, start + value.length);
          expect([name, kind, rest, hidden]).toEqual([name, kind, rest, true]);
        }
      }
    }
    expect(findSecrets("API key=your-key-here", "answer")).toEqual([]);
  });

  const NAMES = [
    "password",
    "API key",
    "API keys",
    "Access tokens",
    "tokens",
    "passwords",
    "Password (staging)",
    "Token for staging",
    "**Client secrets**",
    "API_KEY_STAGING",
    "Password 2",
    "Secrets [new]",
    "Credentials of the new server",
    "API key – staging",
    "Password, the one for the new server",
  ];
  const LEADS = {
    "on the line": ": ",
    "with =": " = ",
    "with a wide colon": "： ",
    "behind -": ": - ",
    "behind *": ": * ",
    "behind •": ": • ",
    "behind →": ": → ",
    "behind a number": ": 1. ",
    "behind a number and a bracket": ": 2) ",
    "behind a letter in brackets": ": (a) ",
    "behind a number in a circle": ": ① ",
    "behind a box": ": - [ ] ",
    "in a list below": ":\n- ",
    "in a numbered list below": ":\n1. ",
  };

  test.each(Object.entries(LEADS))(
    "are hidden behind a name of several, or with words behind it: %s",
    (what, lead) => {
      for (const name of NAMES) {
        for (const [kind, value] of Object.entries({
          hex: hexWord(`${name}${lead}`),
          "a short password": fakeSecret("password"),
          UUID: uuid(`${name}${lead}`),
          "a UUID of few digits": plainUuid(`${name}${lead}`),
        })) {
          // No random characters: read on the line of its name alone.
          const near = !what.endsWith("below") && !name.includes(",");
          if (kind === "a short password" && !near) continue;
          const text = `${name}${lead}${value}`;
          const start = text.length - value.length;
          for (const use of ["answer", "log"] as const) {
            const hidden = covers(findSecrets(text, use), start, text.length);
            expect([name, kind, use, hidden]).toEqual([name, kind, use, true]);
          }
        }
      }
    },
  );

  test("a UUID right behind a secret name is refused in a push and a file unless it is a placeholder's, and hidden from people and logs either way", () => {
    for (const name of ["api_key", "tokens", "CLIENT_SECRET_STAGING"]) {
      for (const [value, refused] of [
        [uuid(name), true],
        [uuidOfDigits(name, 8), true],
        [uuidOfDigits(name, 7), false],
        [uuidOfDigits(name, 7).toUpperCase(), false],
        [plainUuid(name), false],
      ] as const) {
        const text = `${name} = "${value}"`;
        for (const use of ["code", "file"] as const) {
          const rules = findSecrets(text, use).map(({ rule }) => rule);
          expect([name, use, rules]).toEqual([
            name,
            use,
            refused ? expect.arrayContaining(["generic-api-key"]) : [],
          ]);
        }
        for (const use of ["answer", "log"] as const) {
          const kept = replaceSecrets(text, findSecrets(text, use), () => "");
          expect([name, use, kept.includes(value)]).toEqual([name, use, false]);
        }
      }
    }
  });

  test("a value of few digits that is no UUID is refused in a file", () => {
    const value = plainUuid("no dashes").replaceAll("-", "");
    expect(findSecrets(`password = "${value}"`, "file")).not.toEqual([]);
  });

  test("a placeholder with more to it is refused in a file", () => {
    const value = uuidOfDigits("more to it", 7);
    for (const name of ["api_key", "password", "CLIENT_SECRET_STAGING"]) {
      expect([name, findSecrets(`${name} = "${value}"`, "file")]).toEqual([
        name,
        [],
      ]);
      for (const more of ["a", "9", "-", "-a", ".", ".a"]) {
        const before = [...more].reverse().join("");
        for (const [side, text] of [
          ["behind", `${name} = "${value}${more}"`],
          ["before", `${name} = "${before}${value}"`],
          ["and a name", `${name}=${value}${more}API_KEY="${word(name)}"`],
        ] as const) {
          const refused = findSecrets(text, "file").length > 0;
          expect([name, more, side, refused]).toEqual([name, more, side, true]);
        }
      }
    }
  });

  test("a placeholder is hidden where its place alone makes it a key", () => {
    const value = uuidOfDigits("in place of a key", 7);
    for (const [what, text] of Object.entries({
      header: `Authorization: Bearer ${value}`,
      "a user of an address": `https://${value}@${host}`,
      "a password of an address": `https://ada:${value}@${host}`,
      "a login of a command": `curl -u ada:${value} https://example.com`,
    })) {
      const kept = replaceSecrets(text, findSecrets(text, "shapes"), () => "");
      expect([what, kept.includes(value)]).toEqual([what, false]);
    }
  });

  test("a value beside a placeholder is refused as it is beside a word", () => {
    const value = hexWord("beside");
    for (const [what, form] of Object.entries({
      "a comment": (first: string) =>
        `api_key = "${first}" // real one: ${value}`,
      "a long comment": (first: string) =>
        `api_key = "${first}" // this is the one: ${value}`,
      "a comment in Korean": (first: string) =>
        `api_key = "${first}" // 운영 서버의 진짜 값은: ${value}`,
      "a mark behind": (first: string) =>
        `password = ${first}; this is the new one: ${value}`,
      "words between": (first: string) => `api_key: - ${first} url: ${value}`,
      "behind several": (first: string) =>
        `${`api_key = "${first}"\n`.repeat(4)}api_key = "${first}" // real one: ${value}`,
    })) {
      for (const first of ["changeme", uuidOfDigits(what, 7)]) {
        const text = form(first);
        const at = text.indexOf(value);
        const found = findSecrets(text, "file");
        const refused = covers(found, at, at + value.length);
        expect([what, first, refused]).toEqual([what, first, true]);
      }
    }
  });

  test("are hidden whatever other name stands before theirs", () => {
    for (const before of [
      "Passwords of the new server: see below. ",
      "Tokens used today: 1,234. ",
      "Token for session: ",
      "cookies: a=b1c2;",
      `tokens=${fakeSecret("password")},`,
    ]) {
      for (const name of ["Password (request id)", "Secret key id", "tokens"]) {
        for (const value of [word(before + name), uuid(before + name)]) {
          const text = `${before}${name}=${value}`;
          const at = text.length - value.length;
          const hidden = covers(findSecrets(text, "answer"), at, text.length);
          expect([before, name, hidden]).toEqual([before, name, true]);
        }
      }
    }
  });

  test("are hidden with a longer name glued behind them", () => {
    const value = fakeSecret("password");
    const text = `Secret key id: - ${value}.API_KEY_STAGING:${uuid("glued")}' `;
    const kept = replaceSecrets(text, findSecrets(text, "answer"), () => "");
    expect(kept.includes(value)).toBe(false);
  });

  test("take time in proportion to the text, one long value included", () => {
    const hex = fakeBytes("long value", 60_000).toString("hex");
    const text = `Password for the new server, see below: here it is ${hex}==`;
    prepareAllRules();
    const before = process.threadCpuUsage();
    findSecrets(text, "answer", { timeLimitMs: 60_000 });
    const { user, system } = process.threadCpuUsage(before);
    // Some 5 ms; one that reads the value once for each character takes seconds.
    expect((user + system) / 1_000).toBeLessThan(500);
  });

  test("a placeholder in angle brackets is found nowhere", () => {
    for (const value of ["<token>", "<your-token>"]) {
      for (const use of ["code", "file", "answer", "log"] as const) {
        expect(findSecrets(`api_key = "${value}"`, use)).toEqual([]);
      }
    }
  });

  test("are left when the name is of an object, a count, or a setting beside the secret", () => {
    for (const text of [
      `session: ${uuid("session")}`,
      `Request ID: ${uuid("request")}`,
      `Token of this very run, request_id: ${uuid("own name")}`,
      `Tokens for this run (run ID): ${uuid("run")}`,
      `Password reset link for the user: ${uuid("user")}`,
      "Input tokens: 1,234,567 and output tokens: 89,012",
      "cache_creation_1h_input_tokens: 1234567",
      `Tokens used today: 1,234,567 in session ${uuid("counted")}`,
      `Tokens used today: 1,234,567 by ${word("counted")}`,
      `Tokens of the new server: see session ${uuid("shown")}`,
      `Tokens of the new server: request_id=${uuid("shown")}`,
      `API_KEY_STAGING: made in run ${uuid("shown")}`,
      `Tokens of the new server: ${"an ordinary word ".repeat(7)}${word("far")}`,
      "tokens: 1234567",
      "token_type: oauth2x9k",
      "API keys: see docs/setup/first-steps.md",
      "Passwords (staging): - ask the team for one",
      "Tokens: - https://example.com/docs/keys",
    ]) {
      expect([text, findSecrets(text, "answer")]).toEqual([text, []]);
    }
  });

  test("are left when they are no random characters, or stand far behind", () => {
    const far = `${"An ordinary line.\n".repeat(80)}${word("far")}`;
    for (const rest of [
      "see example-org/example-repository#1234 and docs/setup/first-steps.md",
      "- made on 2026-12-27T10:00:00Z by release-2.14.0",
      "read https://example.com/docs/keys?page=2 first",
      "call session.updatedAt.toISOString() or sha256HashOf(input)",
      "set WERFT_PUBLIC_BASE_URL and MAX_TURN_COST_USD",
      far,
    ]) {
      const text = `API key: ask the team for one.\n\n${rest}`;
      expect([rest, findSecrets(text, "answer")]).toEqual([rest, []]);
    }
  });

  test("are no reason to refuse a file or a push", () => {
    const text = `token: see below.\n\n${word("pushed")}`;
    expect(findSecrets(text, "answer")).toMatchObject([{ line: 3 }]);
    for (const use of ["shapes", "code"] as const) {
      expect([use, findSecrets(text, use)]).toEqual([use, []]);
    }
  });
});

describe("the parts of the generic rule of gitleaks", () => {
  const texts = [
    ...PACKAGE_RULES.filter(({ name }) => name.startsWith("generic-joined-")),
    { name: "generic-id-value", text: OURS["generic-id-value"] ?? "" },
  ];

  test("are refused under its one name, and people read all but the value of a secret name", () => {
    expect(texts).toHaveLength(3);
    for (const { name, text } of texts) {
      const rules = (use: SecretUse) => [
        ...new Set(findSecrets(text, use).map(({ rule }) => rule)),
      ];
      for (const use of ["code", "file"] as const) {
        expect([name, use, rules(use)]).toEqual([
          name,
          use,
          ["generic-api-key"],
        ]);
      }
      expect([name, rules("shapes")]).toEqual([name, []]);
      const hidden = /token/.test(text) ? ["value-after-name"] : [];
      for (const use of ["answer", "log"] as const) {
        expect([name, use, rules(use)]).toEqual([name, use, hidden]);
      }
    }
  });
});

describe("a reference to a value kept elsewhere", () => {
  // The forms the exceptions of the rules name.
  const places = (value: string) => [
    `Authorization: ${value}`,
    `token: ${value}\n`,
    `password:\n  ${value}\n`,
    `Bearer ${value}`,
    `https://ada:${value}@${host}`,
    `https://${value}@${host}`,
  ];

  test("is no secret", () => {
    for (const reference of [
      "$API_TOKEN",
      "${API_TOKEN}",
      "${input.token}",
      "{{ api_token }}",
      "<your-token>",
    ]) {
      for (const text of places(reference)) {
        expect([text, findSecrets(text, "code")]).toEqual([text, []]);
      }
    }
  });

  const mixed = (value: string) => [
    `\${API_TOKEN:-${value}}`,
    `\${API_TOKEN}${value}`,
    `${value}\${API_TOKEN}`,
    `$API_TOKEN-${value}`,
    `<${value}>`,
  ];

  test("hides no value beside it, behind it or as its default", () => {
    for (const label of ["a", "b", "c", "d", "e"]) {
      const value = word(label);
      for (const text of mixed(value).flatMap(places)) {
        const at = text.indexOf(value);
        for (const use of ["answer", "file"] as const) {
          const hidden = covers(findSecrets(text, use), at, at + value.length);
          const form = text.replace(value, "…");
          expect([form, use, hidden]).toEqual([form, use, true]);
        }
      }
    }
  });

  test("is all an exception lets by: no value is found only without them", () => {
    const strict = new Filter(
      WERFT_RULES.replaceAll(
        /\n\[\[rules\.allowlists\]\]\nregexes = [^\n]*/g,
        "",
      ),
    );
    let seen = 0;
    for (let label = 0; label < 40; label++) {
      const value = word(`exception ${label}`);
      for (const text of [
        value,
        ...mixed(value),
        `{{ api_token }}${value}`,
        `<your-token>${value}`,
        `the ${value} word`,
      ].flatMap(places)) {
        const at = text.indexOf(value);
        const end = at + value.length;
        const certain = (item: Found) => item.class !== "guess";
        if (!covers(strict.find(text).filter(certain), at, end)) continue;
        seen += 1;
        const form = text.replace(value, "…");
        expect([form, covers(findSecrets(text, "answer"), at, end)]).toEqual([
          form,
          true,
        ]);
      }
    }
    expect(seen).toBeGreaterThan(1_000);
  });
});

describe("the place of a file", () => {
  test("lets a file name none out of the search", () => {
    const text = `token ${fakeSecret("github-pat")}`;
    for (const name of [
      "go.sum",
      "yarn.lock",
      "a/package-lock.json",
      "node_modules/a.js",
      "node_modules/a.yaml",
      "vendor/b.go",
      ".gitleaks.toml",
      "photo.png",
    ]) {
      for (const use of ["file", "code"] as const) {
        expect(findSecrets(text, use, rulePathOf(name))).not.toEqual([]);
      }
    }
  });

  test("reaches the rules for certain files", () => {
    for (const { name, text, path } of PACKAGE_RULES) {
      if (path === undefined) continue;
      expect([
        name,
        findSecrets(text, "code", rulePathOf(path)).map(({ rule }) => rule),
      ]).toEqual([name, expect.arrayContaining([name])]);
    }
  });
});

describe("the time of a direct search", () => {
  const long = `${"word ".repeat(2_000)}${fakeSecret("github-pat")}`;

  test("does not count a stop of the machine: the search is made again", async () => {
    const found = findSecrets(long, "answer");
    expect(found).not.toEqual([]);
    expect(await whileChecksFail(() => findSecrets(long, "answer"), 3)).toEqual(
      found,
    );
    // One that keeps standing still is told, and not waited for.
    await expect(
      whileChecksFail(async () => findSecrets(long, "answer"), 4),
    ).rejects.toMatchObject({ code: "TIME_LIMIT" });
  });

  test("ends once the thread has worked that long, over all in one limit", async () => {
    prepareAllRules();
    let searches = 0;
    const work = () => {
      searches += 1;
      workFor(INLINE_LIMIT_MS);
      throw new SecretFilterError("TIME_LIMIT", "worked all of its time");
    };
    await whileFinding(work, () =>
      inOneLimit(() => {
        for (const text of [long, `${long} again`, "short"]) {
          expect(() => findSecrets(text, "answer")).toThrow(SecretFilterError);
        }
      }),
    );
    expect(searches).toBe(1);
  });

  /** Searches `texts` in one limit while each takes `ms` of the thread's clock. */
  async function eachTaking(ms: number, texts: readonly string[]) {
    prepareAllRules();
    const { find } = Filter.prototype;
    let clock = 0;
    const reading = spyOn(process, "threadCpuUsage").mockImplementation(() => ({
      user: clock * 1_000,
      system: 0,
    }));
    try {
      return await whileFinding(
        function (this: Filter, ...asked) {
          clock += ms;
          return find.apply(this, asked);
        },
        () =>
          inOneLimit(() =>
            texts.map((text) => {
              try {
                return findSecrets(text, "answer").length > 0
                  ? "found"
                  : "none";
              } catch (error) {
                return (error as SecretFilterError).code;
              }
            }),
          ),
      );
    } finally {
      reading.mockRestore();
    }
  }
  const key = `the key is ${fakeSecret("github-pat")}`;

  test("several short texts are all searched to their end", async () => {
    expect(
      await eachTaking(INLINE_LIMIT_MS * 3, ["a note", key, "", key]),
    ).toEqual(["none", "found", "none", "found"]);
  });

  test("a long text cut into short ones has the time of a long text", async () => {
    const piece = "word ".repeat(200);
    const found = await eachTaking(INLINE_LIMIT_MS, Array(8).fill(piece));
    // Four of them are 4,000 characters, and with the fifth they are long.
    expect(found).toEqual([
      ...Array(4).fill("none"),
      ...Array(4).fill("TIME_LIMIT"),
    ]);
    expect(await eachTaking(INLINE_LIMIT_MS, [long, key])).toEqual([
      "found",
      "TIME_LIMIT",
    ]);
  });

  test("short texts have one second between them, and past it are refused", async () => {
    expect(await eachTaking(400, Array(5).fill(key))).toEqual([
      "found",
      "found",
      "found",
      "TIME_LIMIT",
      "TIME_LIMIT",
    ]);
  });
});

describe("the start of a process", () => {
  const samples: [string, string, { path?: string }][] = [
    ...PACKAGE_RULES.map(({ name, text, path }): (typeof samples)[number] => [
      name,
      text,
      path === undefined ? {} : { path },
    ]),
    ...Object.entries(OURS).map(([id, text]): (typeof samples)[number] => [
      id,
      text,
      {},
    ]),
  ];
  const everyRule = new Filter(WERFT_RULES);
  everyRule.find(WERFT_RULES);

  // A rule not prepared in time would leave its value in a log line.
  test.each(samples)(
    "a filter that has read nothing yet finds what one with every rule prepared does: %s",
    (_, text, where) => {
      const [first] = everyRule.find(text, where);
      if (first === undefined) throw new Error("the sample holds nothing");
      const { start, end } = first;
      const cut = text.slice(0, start) + text.slice(start, end).slice(0, 3);
      const filledTo = (length: number) =>
        `${"word\n".repeat(length / 5)}`.slice(0, length - text.length - 1) +
        `\n${text}`;
      for (const read of [
        text,
        cut + text.slice(end),
        filledTo(4 * 1024),
        filledTo(4 * 1024 + 1),
      ]) {
        expect(new Filter(WERFT_RULES).find(read, where)).toEqual(
          everyRule.find(read, where),
        );
      }
    },
  );

  // Preparing all the rules takes a worker as long as the rest of its start.
  test("prepares them all for its first long text, and not for its log lines", () => {
    // In a process of its own: the tests share one, where they are prepared.
    const { stdout } = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `const { Filter } = await import("@94soon/secret-filter");
        const { WERFT_RULES } = await import("./secret-rules.ts");
        const { logRecord } = await import("./log-record.ts");
        const { findSecrets } = await import("./secret-filter.ts");
        const { find } = Filter.prototype;
        const searched = [];
        Filter.prototype.find = function (text, options) {
          searched.push(text === WERFT_RULES ? "rules" : text.length > 4096 ? "long" : "short");
          return find.call(this, text, options);
        };
        logRecord({ at: new Date(), level: "info", message: "worker.claimed" });
        findSecrets("word ".repeat(2000), "answer");
        findSecrets("word ".repeat(2000), "answer");
        console.log(JSON.stringify(searched));`,
      ],
      { cwd: import.meta.dir },
    );
    expect(JSON.parse(stdout.toString())).toEqual([
      // Once for the rules it needs, and once for its answer.
      "short",
      "short",
      "rules",
      "long",
      "long",
    ]);
  });

  describe("on a slow CPU", () => {
    const RULES = 30;
    const PREPARING_MS = 50;
    const heavy = { "takes-600": 600, "takes-ever": 600_000 };

    /**
     * Runs `run` with the filter of a process that has read nothing. Only its
     * searches move the clock: `PREPARING_MS` for each rule whose word, `rule7.`,
     * comes up first, and what `heavy` says. The wall runs `wall` times as fast,
     * and the first `stops` searches are held up until their limit.
     */
    async function inNewProcess<T>(
      run: (filter: typeof import("./secret-filter.ts")) => T,
      { wall = 1, stops = 0 } = {},
    ): Promise<{ value: T; workedMs: number }> {
      const filter = await import(
        `./secret-filter.ts?process=${crypto.randomUUID()}`
      );
      const unprepared = new Set(
        Array.from({ length: RULES }, (_, at) => `rule${at}.`),
      );
      let clock = 0;
      let held = 0;
      const reading = spyOn(process, "threadCpuUsage").mockImplementation(
        () => ({ user: clock * 1_000, system: 0 }),
      );
      const late = () => new SecretFilterError("TIME_LIMIT", "out of time");
      try {
        const value = await whileFinding(
          (text, { timeLimitMs = Number.POSITIVE_INFINITY } = {}) => {
            if (timeLimitMs < Number.POSITIVE_INFINITY && held++ < stops) {
              throw late();
            }
            const end = clock + timeLimitMs / wall;
            const work = (ms: number) => {
              clock = Math.min(clock + ms, end);
              if (clock === end) throw late();
            };
            for (const rule of unprepared) {
              if (text !== WERFT_RULES && !text.includes(rule)) continue;
              work(PREPARING_MS);
              unprepared.delete(rule);
            }
            for (const [name, ms] of Object.entries(heavy)) {
              if (text.includes(name)) work(ms);
            }
            return [];
          },
          () => run(filter),
        );
        return { value, workedMs: clock };
      } finally {
        reading.mockRestore();
      }
    }

    type Searches = Pick<
      typeof import("./secret-filter.ts"),
      "findSecrets" | "inOneLimit"
    >;
    const each = ({ findSecrets }: Searches, texts: readonly string[]) =>
      texts.map((text) => {
        try {
          return findSecrets(text, "answer").length;
        } catch (error) {
          return (error as SecretFilterError).code;
        }
      });
    const together = (filter: Searches, texts: readonly string[]) =>
      filter.inOneLimit(() => each(filter, texts));

    const lines = Array.from({ length: RULES }, (_, at) => `see rule${at}.`);
    const ALL_RULES_MS = RULES * PREPARING_MS;
    const scenes: [string, typeof each, string[]][] = [
      ["a short text", each, [lines.join("\n")]],
      ["a long text", each, [lines.join("\n").padEnd(5_000, " word")]],
      ["short texts in one limit", together, lines],
      [
        "texts in one limit that turn long",
        together,
        lines.map((line) => line.padEnd(200, " word")),
      ],
      [
        "a long text behind a short one in one limit",
        together,
        ["see rule1.", "word ".repeat(1_000)],
      ],
    ];
    test.each(scenes)(
      "the time its rules take is not the time of %s",
      async (_, search, texts) => {
        for (const machine of [{}, { wall: 20 }, { stops: 1 }, { stops: 2 }]) {
          const { value } = await inNewProcess(
            (filter) => [search(filter, texts), search(filter, texts)],
            machine,
          );
          const nothing = texts.map(() => 0);
          expect(value, JSON.stringify(machine)).toEqual([nothing, nothing]);
        }
      },
    );

    test("a text without end still ends at its limit", async () => {
      const short = "takes-ever, see rule1.";
      const alone = await inNewProcess((filter) => each(filter, [short]));
      expect(alone.value).toEqual(["TIME_LIMIT"]);
      // Once to prepare its rules, and once for its answer.
      expect(alone.workedMs).toBe(1_000 + ALL_RULES_MS - PREPARING_MS + 1_000);

      const long = short.padEnd(5_000, " word");
      const one = await inNewProcess((filter) => each(filter, [long]));
      expect(one.value).toEqual(["TIME_LIMIT"]);
      expect(one.workedMs).toBe(ALL_RULES_MS + INLINE_LIMIT_MS);

      const first = await inNewProcess((filter) =>
        together(filter, [short, "see rule2.", long]),
      );
      expect(first.value).toEqual(Array(3).fill("TIME_LIMIT"));
      expect(first.workedMs).toBe(alone.workedMs);
    });

    test("short texts past the limit they share are not searched at all", async () => {
      const { value, workedMs } = await inNewProcess((filter) =>
        together(filter, Array(4).fill("takes-600")),
      );
      expect(value).toEqual([0, ...Array(3).fill("TIME_LIMIT")]);
      expect(workedMs).toBe(600 + 600 + 600 + 400);
    });
  });
});

describe("a search with no answer", () => {
  test("throws, and never reads as nothing found", () => {
    const large = "a ".repeat(17 * 1024 * 1024);
    for (const use of ["shapes", "answer", "log", "file", "code"] as const) {
      expect(() => findSecrets(large, use)).toThrow(SecretFilterError);
    }
    expect(() => findLiterals(large, [word("literal")])).toThrow(
      SecretFilterError,
    );
    const slow = `${"token = ".repeat(200_000)}`;
    expect(() => findSecrets(slow, "log", { timeLimitMs: 0.001 })).toThrow(
      SecretFilterError,
    );
  });
});

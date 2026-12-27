import { describe, expect, test } from "bun:test";
import { Filter } from "@94soon/secret-filter";
import {
  fakeBytes,
  fakeOfEveryRule,
  fakeSecret,
  fakeWerftToken,
} from "@werft-ai/testkit/secret-shapes";
import {
  type Found,
  findLiterals,
  findSecrets,
  rulePathOf,
  SecretFilterError,
  type SecretUse,
} from "./secret-filter.ts";
import { WERFT_RULES } from "./secret-rules.ts";

const word = (label: string) => fakeBytes(label, 24).toString("base64url");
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

/** A UUID of enough different digits for the rule, which asks for some. */
const uuid = (label: string): string => {
  const hex = fakeBytes(label, 16).toString("hex");
  if (new Set(hex).size < 13) return uuid(`${label}+`);
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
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
  "header-value": `Authorization: Digest ${long}`,
  "named-value": `password=$'${fakeSecret("strong-password")}'`,
  "quoted-header": `curl -H 'X-Api-Key: ${long.slice(0, 9)} ${long.slice(9)}'`,
  "next-line-value": `password:\n  ${long}\n`,
  "log-url-login": `https://ada@${host}`,
  "log-bearer": "Bearer abc",
  "inline-value": `12:password: ${fakeSecret("strong-password")} # old`,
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

describe("the parts of the generic rule of gitleaks", () => {
  const texts = [
    ...PACKAGE_RULES.filter(({ name }) => name.startsWith("generic-joined-")),
    { name: "generic-id-value", text: OURS["generic-id-value"] ?? "" },
  ];

  test("are refused under its one name, and hide nothing people read", () => {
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
      for (const use of ["shapes", "answer", "log"] as const) {
        expect([name, use, rules(use)]).toEqual([name, use, []]);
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
  test("is a name of ours with the ending a rule goes by", () => {
    for (const name of ["go.sum", "a/package-lock.json", "gitleaks.toml"]) {
      expect(rulePathOf(name).path ?? "").not.toContain(name);
    }
    expect(rulePathOf("src/run.sh")).toEqual({});
  });

  test("lets a file name none out of the search", () => {
    const text = `token ${fakeSecret("github-pat")}`;
    for (const name of [
      "go.sum",
      "yarn.lock",
      "a/package-lock.json",
      "node_modules/a.js",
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

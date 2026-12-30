import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  fakeSecret,
  fakeSecrets,
  fakeWerftToken,
  slowToSearch,
  unsaid,
  whileChecksFail,
} from "@werft-ai/testkit/secret-shapes";

import {
  countSecretShapes,
  maskSecretShapes,
  REDACTED,
  redactRecord,
  redactValue,
  sanitizeFields,
  sanitizeText,
} from "./redaction.ts";
import { INLINE_LIMIT_MS, SecretFilterError } from "./secret-filter.ts";
import { maskForReader, maskOrWithhold } from "./secret-mask.ts";
import { SecretScrubber } from "./secret-scrubber.ts";
import { mint, WIRE_VALUES, type WireValueShape } from "./wire-values.ts";

/**
 * Random characters start by chance as a token does (`-ab_…`), and are hidden
 * for it. Such a `_` is drawn again.
 */
const redrawn = (value: string) =>
  value.replaceAll(/(?<=[-_.](?!pat_)[a-z]{2,4})_/g, "0");

const secretShapes = () =>
  fakeSecrets()
    .filter((fake) => fake.shape !== "private_key")
    .map(({ shape, value, nearMisses }) => ({
      shape,
      value: redrawn(value),
      nearMisses: nearMisses.map(redrawn),
    }));

const travelsInAddresses = (shape: string) =>
  shape.startsWith("platform_token") || shape === "mcp_grant";

const FIXED_LENGTH = [
  "aws_access_key",
  "aws_session_key",
  "google_api_key",
  "npm_token",
];

describe("masking", () => {
  test("every way of masking leaves the one marker [REDACTED]", () => {
    const [fake] = fakeSecrets();
    const value = fake?.value ?? "";
    const held = crypto.randomUUID();
    const said = `sent ${value} and ${held}`;
    const outputs = [
      maskSecretShapes(said),
      sanitizeText(said),
      JSON.stringify(sanitizeFields({ error: said, token: held })),
      JSON.stringify(redactValue({ error: said, token: held })),
      new SecretScrubber([value, held]).scrub(said),
    ];
    expect(REDACTED).toBe("[REDACTED]");
    for (const output of outputs) {
      expect(output.includes(value)).toBe(false);
      expect(output).toContain(REDACTED);
      expect(output.replaceAll(REDACTED, "")).not.toMatch(/redacted/i);
    }
  });

  test("a credential that follows an underscore is masked, in text and in a field", () => {
    const leaked: string[] = [];
    for (const fake of secretShapes()) {
      const said = `E_${fake.value}`;
      const inField = sanitizeFields({ code: said, note: `got ${said} twice` });
      if (
        sanitizeText(said) !== `E_${REDACTED}` ||
        inField.code !== `E_${REDACTED}` ||
        inField.note !== `got E_${REDACTED} twice`
      ) {
        leaked.push(fake.shape);
      }
    }
    expect(leaked).toEqual([]);
  });

  test("a near miss after an underscore, a hyphen or a space stays", () => {
    const changed: string[] = [];
    for (const fake of secretShapes()) {
      for (const miss of fake.nearMisses) {
        for (const lead of ["E_", "task-", "task "]) {
          if (sanitizeText(`${lead}${miss}`) !== `${lead}${miss}`) {
            changed.push(`${fake.shape} after ${lead}`);
          }
        }
      }
    }
    expect(changed).toEqual([]);
  });

  test("a value glued to letters or digits is part of a word, not a credential", () => {
    const masked: string[] = [];
    // Not GitHub's and Slack's: their prefixes are found inside a word too.
    for (const fake of secretShapes()) {
      if (/^(?:github|slack)/.test(fake.shape)) continue;
      for (const lead of ["ab", "9", "Q"]) {
        if (sanitizeText(`${lead}${fake.value}`) !== `${lead}${fake.value}`) {
          masked.push(`${fake.shape} after ${lead}`);
        }
      }
    }
    expect(masked).toEqual([]);
  });

  test("a platform token and a grant are masked inside an address encoded once or twice", () => {
    const leaked: string[] = [];
    const encoded = [
      encodeURIComponent,
      (text: string) => encodeURIComponent(encodeURIComponent(text)),
      (text: string) =>
        encodeURIComponent(text).replace(/%../g, (hex) => hex.toLowerCase()),
    ];
    for (const { shape, value } of fakeSecrets()) {
      if (!travelsInAddresses(shape)) continue;
      for (const lead of [
        "https://werft.example/invite#token=",
        "https://werft.example/invite/",
        "https://werft.example/login#setup=",
      ]) {
        for (const [index, encode] of encoded.entries()) {
          const shown = sanitizeText(`${encode(`${lead}${value}&next=1`)} end`);
          // Behind an encoded `token=` nothing says where the value ends, so
          // the encoded address goes with it.
          const kept = lead.endsWith("token=")
            ? !shown.includes(value) && shown.endsWith(" end")
            : shown === `${encode(lead)}${REDACTED}${encode("&next=1")} end`;
          if (!kept) leaked.push(`${shape} after ${lead}, ${index}`);
        }
      }
    }
    expect(leaked).toEqual([]);
  });

  test("every value the definition masks is masked, in each shape it may have", () => {
    const random = () => randomBytes(32).toString("base64url");
    const starts = Object.values<WireValueShape>(WIRE_VALUES)
      .filter(({ masked, prefix }) => masked && prefix !== "")
      .flatMap(({ prefix, reads = [] }) => [prefix, ...reads])
      // Signed, not a prefix and random bytes: the shape "mcp_grant" above.
      .filter((start) => start !== WIRE_VALUES.builtinMcpGrant.prefix);
    expect(starts).toContain("csp_");
    expect(starts).toContain("werft_");
    const leaked = starts.filter(
      (start) =>
        sanitizeText(`got ${start}${random()} now`) !== `got ${REDACTED} now`,
    );
    expect(leaked).toEqual([]);
  });

  test("a trace id, which lets its holder do nothing, stays", () => {
    // Two small letters and `_` would start a token of Werft inside the id.
    const id = mint("egressTraceId").replaceAll("_", "-");
    const said = `got ${id} now`;
    expect(sanitizeText(said)).toBe(said);
  });

  test("the werft_ names that hold no secret stay, however long", () => {
    const names = [
      "werft_slack_link",
      "werft_github_link",
      "werft_app",
      "werft_mcp",
      "__Host-werft_session",
      "__Host-werft_login_flow",
      "werft_conversation_overheard_unlistened_dropped_total",
      `werft_${crypto.randomUUID()}-${crypto.randomUUID()}`,
    ];
    expect(names.map((name) => sanitizeText(name))).toEqual(names);
  });

  test("a value glued to letters or digits stays when a percent sign is further back", () => {
    const masked: string[] = [];
    for (const { shape, value } of secretShapes()) {
      if (!travelsInAddresses(shape)) continue;
      for (const lead of ["%3", "%3Dab9", "%zz", "3D"]) {
        const said = `${lead}${value}`;
        if (sanitizeText(said) !== said) masked.push(`${shape} after ${lead}`);
      }
    }
    expect(masked).toEqual([]);
  });

  test("a credential followed by an underscore and a word is masked, the word stays where the value ends", () => {
    const leaked: string[] = [];
    const eaten: string[] = [];
    for (const fake of secretShapes()) {
      const tail = crypto.randomUUID();
      const said = `E_${fake.value}_${tail}`;
      const shown = sanitizeText(said);
      if (shown.includes(fake.value)) leaked.push(fake.shape);
      // These shapes end where `_` cannot belong to them.
      const endsAtUnderscore =
        fake.shape === "slack" || FIXED_LENGTH.includes(fake.shape);
      if (endsAtUnderscore && shown !== `E_${REDACTED}_${tail}`) {
        eaten.push(fake.shape);
      }
    }
    expect(leaked).toEqual([]);
    expect(eaten).toEqual([]);
  });

  test("a fixed-length credential glued to a letter or a digit at its end stays", () => {
    const masked: string[] = [];
    for (const fake of secretShapes()) {
      if (!FIXED_LENGTH.includes(fake.shape)) continue;
      for (const tail of ["ab", "9", "Q"]) {
        if (sanitizeText(`${fake.value}${tail}`) !== `${fake.value}${tail}`) {
          masked.push(`${fake.shape} before ${tail}`);
        }
      }
    }
    expect(masked).toEqual([]);
  });

  test("ordinary words around a credential stay, whatever joins them", () => {
    const words = [
      "task-sk",
      "E_task-sk",
      "risk-assessment-checklist-v2",
      "ghost-writer-sk-note",
      "E_ghost_writer_note",
      "input_tokens: 345",
      "max_tokens=5",
    ];
    expect(words.map((word) => sanitizeText(word))).toEqual(words);
  });

  test("a bearer value and a URL login after an underscore are masked", () => {
    const word = crypto.randomUUID();
    expect(sanitizeText(`E_Bearer ${word}`)).toBe(`E_Bearer ${REDACTED}`);
    expect(sanitizeText(`E_https://user:${word}@host/path`)).toBe(
      `E_https://${REDACTED}@host/path`,
    );
  });

  test("the value after a sensitive name is masked when an underscore comes before the name", () => {
    const word = crypto.randomUUID();
    for (const name of ["token", "secret", "password", "api_key"]) {
      expect(sanitizeText(`GITHUB_${name}=${word} next`)).toBe(
        `GITHUB_${name}=${REDACTED} next`,
      );
      expect(sanitizeText(`got x_${name}: ${word} next`)).toBe(
        `got x_${name}: ${REDACTED}`,
      );
    }
  });

  test("a value after a name that ends in a sensitive one is masked, and Bearer inside a word is part of it", () => {
    const word = crypto.randomUUID();
    for (const lead of ["ab", "9", "Q"]) {
      for (const name of ["token", "secret", "password", "api_key"]) {
        expect(unsaid(sanitizeText(`${lead}${name}=${word} next`), word)).toBe(
          `${lead}${name}=${REDACTED} next`,
        );
      }
      expect(sanitizeText(`${lead}Bearer ${word}`)).toBe(
        `${lead}Bearer ${word}`,
      );
    }
  });

  test("a text that could not be checked leaves the log line, and is thrown at who hands it on", () => {
    // Longer than the filter takes.
    const long = "a ".repeat(17 * 1024 * 1024);
    expect(sanitizeText(long)).toBe(
      "[text withheld: secret check failed, INPUT_TOO_LARGE]",
    );
    expect(sanitizeFields({ note: long, code: "kept" })).toEqual({
      note: "[text withheld: secret check failed, INPUT_TOO_LARGE]",
      code: "kept",
    });
    expect(() => maskSecretShapes(long)).toThrow(SecretFilterError);
  });

  test("a record is thrown while a check in it is not finished, and says so of a text that is never checked", async () => {
    const record = { note: "fine", token: "x" };
    await expect(
      whileChecksFail(() => redactRecord(record)),
    ).rejects.toMatchObject({ code: "TIME_LIMIT" });
    expect(redactRecord(record)).toEqual(redactValue(record));
    expect(
      redactRecord({ note: "a ".repeat(17 * 1024 * 1024), code: "kept" }),
    ).toEqual({
      note: "[text withheld: secret check failed, INPUT_TOO_LARGE]",
      code: "kept",
    });
  });

  test("a key that counts tokens keeps a value written as a string, the key of a token does not", () => {
    const counts = {
      max_tokens: "4096",
      maxTokens: "4096",
      "max-output-tokens": "4096",
      max_completion_tokens: "4096",
      cache_read_input_tokens: "12",
      token_count: "7",
      tokenCount: "7",
      total_token_count: "7",
      token_limit: "none",
      budget_tokens: "1024",
    };
    expect(redactValue(counts)).toEqual(counts);
    for (const key of [
      "access_token",
      "api-key",
      "apiKey",
      "tokens",
      "refresh_tokens",
      "input_token",
      "max_token_secret",
      "token_count_secret",
      "client_secret",
      "GH_TOKEN",
    ]) {
      expect(redactValue({ [key]: "word" })).toEqual({ [key]: REDACTED });
    }
    // The name keeps no key from being seen by its shape.
    const key = fakeSecret("github-pat");
    const masked = JSON.stringify(redactValue({ max_tokens: key }));
    expect(unsaid(masked, key)).toBe(`{"max_tokens":"${REDACTED}"}`);
  });

  test("a JSON string under a sensitive key is masked, the quotes and the other keys stay", () => {
    const id = crypto.randomUUID();
    for (const name of [
      "password",
      "access_token",
      "api_key",
      "secret",
      "client_secret",
    ]) {
      const word = randomBytes(24).toString("base64url");
      expect(
        sanitizeText(`{"id":"${id}","${name}":"${word}","name":"build"}`),
      ).toBe(`{"id":"${id}","${name}":"${REDACTED}","name":"build"}`);
      expect(sanitizeText(`{"${name}": "${word}\\"${word}"}`)).toBe(
        `{"${name}": "${REDACTED}"}`,
      );
    }
  });

  test("a JSON string under an ordinary key stays", () => {
    const said = `{"name":"${crypto.randomUUID()}","id":"${crypto.randomUUID()}"}`;
    expect(sanitizeText(said)).toBe(said);
  });

  test("three dotted base64url parts after eyJ are masked whole, whatever the middle part starts with", () => {
    const segment = () => randomBytes(24).toString("base64url");
    const header = Buffer.from(
      JSON.stringify({ alg: "HS256", kid: crypto.randomUUID() }),
    ).toString("base64url");
    const token = `${header}.${segment()}.${segment()}`;
    expect(unsaid(sanitizeText(`sent ${token} now`), token)).toBe(
      `sent ${REDACTED} now`,
    );
  });

  test("counting takes each credential shape once wherever it is held, and what a name or a place alone calls secret not at all", () => {
    const all = secretShapes();
    for (const { shape, value, nearMisses } of all) {
      expect([shape, countSecretShapes(`a ${value} b`)]).toEqual([shape, 1]);
      expect([shape, countSecretShapes(nearMisses)]).toEqual([shape, 0]);
    }
    const values = all.map(({ value }) => value);
    expect(countSecretShapes(values.join(" "))).toBe(values.length);
    expect(countSecretShapes({ a: [values[0]], b: { c: values[1] } })).toBe(2);
    const word = crypto.randomUUID();
    expect(
      countSecretShapes([
        { token: word, password: word },
        `password: ${word} Bearer ${word}`,
        `https://me:${word}@example.invalid/`,
        7,
        null,
        undefined,
      ]),
    ).toBe(0);
  });

  test("an eyJ word that is not three dotted parts stays", () => {
    const hex = () => randomBytes(12).toString("hex");
    const words = [`eyJ${hex()}`, `eyJ${hex()}.${hex()}`];
    expect(words.map((word) => sanitizeText(word))).toEqual(words);
  });

  test("holds its thread for a moment only, whatever a long input is made of", () => {
    const ways: Record<string, (text: string) => unknown> = {
      sanitizeText,
      maskSecretShapes,
      countSecretShapes,
      maskForReader,
      maskOrWithhold,
      sanitizeFields: (text) => sanitizeFields({ a: text, b: [text, text] }),
      "many short ones": (text) =>
        maskOrWithhold(Array(1_000).fill(text.slice(0, 4_000))),
    };
    // The rules are loaded once, before.
    sanitizeText("a");
    const long = [
      slowToSearch(200_000),
      `${fakeWerftToken("wct_")} `.repeat(5_000),
      `https://${":".repeat(400_000)}`,
      "ab_a-".repeat(100_000),
      `Bearer ${" ".repeat(400_000)}`,
      `-----BEGIN ${"A ".repeat(200_000)}`,
      `eyJ${"a".repeat(400_000)}`,
      `eyJ${"a".repeat(20)}.eyJ${"-".repeat(400_000)}`,
      "password=x:".repeat(50_000),
      `"password":"${"\\a".repeat(200_000)}`,
    ];
    for (const [at, text] of long.entries()) {
      for (const [way, run] of Object.entries(ways)) {
        const started = performance.now();
        try {
          run(text);
        } catch (error) {
          expect(error).toMatchObject({ code: "TIME_LIMIT" });
        }
        const ms = performance.now() - started;
        // Ten times the limit, for a machine that is busy.
        const long = ms > INLINE_LIMIT_MS * 10 ? ms : "short";
        expect([at, way, long]).toEqual([at, way, "short"]);
      }
    }
  }, 20_000);
});

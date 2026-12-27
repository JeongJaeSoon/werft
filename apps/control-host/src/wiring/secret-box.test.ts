import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { fakeKeyRef } from "@werft-ai/platform/testing/key-wrapper";
import {
  type ConfiguredKey,
  loadSecretKey,
  MasterKeyError,
  SECRET_KEY_FILE_SETTING,
  SECRET_KEY_SETTING,
} from "./secret-box.ts";

const HEX = randomBytes(32).toString("hex");
const OTHER_HEX = randomBytes(32).toString("hex");
const ADDRESS = fakeKeyRef();
const ID = crypto.randomUUID();
const MULTI_REGION = `mrk-${randomBytes(16).toString("hex")}`;

const files = (content: Record<string, string>) => (path: string) => {
  const value = content[path];
  if (value === undefined) throw new Error("ENOENT");
  return value;
};
const holds = (key: ConfiguredKey, hex: string) =>
  key.kind === "key" && key.key.bytes().equals(Buffer.from(hex, "hex"));

/** The refusal's reason, once its message is seen to hold none of `written`. */
function reasonOf(run: () => unknown, ...written: string[]) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(MasterKeyError);
    const { reason, message } = error as MasterKeyError;
    for (const text of [HEX, OTHER_HEX, ...written]) {
      expect(text !== "" && message.includes(text)).toBe(false);
    }
    return reason;
  }
  throw new Error("loaded");
}

describe("the shapes the key's setting takes", () => {
  test.each([
    ["in lower case", HEX],
    ["in upper case", HEX.toUpperCase()],
  ])("64 hex characters %s are the key", (_name, value) => {
    expect(holds(loadSecretKey({ [SECRET_KEY_SETTING]: value }), HEX)).toBe(
      true,
    );
  });

  test.each([
    `arn:aws:kms:ap-northeast-1:123456789012:key/${ID}`,
    `arn:aws:kms:us-east-1:123456789012:key/${MULTI_REGION}`,
    `arn:aws-us-gov:kms:us-gov-west-1:123456789012:key/${ID}`,
    `arn:aws-cn:kms:cn-north-1:123456789012:key/${ID}`,
  ])("%s is a key service's address", (value) => {
    expect(loadSecretKey({ [SECRET_KEY_SETTING]: value })).toEqual({
      kind: "service",
      ref: value,
    });
  });

  test.each([
    ["a word", "not-a-key"],
    ["63 hex characters", HEX.slice(1)],
    ["65 hex characters", `${HEX}a`],
    ["a character that is not hex", `${HEX.slice(1)}g`],
    ["a space before", ` ${HEX}`],
    ["base64", randomBytes(32).toString("base64")],
    ["an alias", "arn:aws:kms:ap-northeast-1:123456789012:alias/werft"],
    ["an alias's name", "alias/werft"],
    ["a key id alone", ID],
    ["an address with no region", `arn:aws:kms::123456789012:key/${ID}`],
    ["an address with no account", `arn:aws:kms:us-east-1::key/${ID}`],
    ["another service's", `arn:aws:s3:us-east-1:123456789012:key/${ID}`],
    ["another partition", `arn:other:kms:us-east-1:123456789012:key/${ID}`],
    ["an address with more after it", `${ADDRESS}/x`],
    ["two lines", `${ADDRESS}\n${ADDRESS}`],
    [
      "a region that is a host",
      `arn:aws:kms:us-east-1.example.com:123456789012:key/${ID}`,
    ],
  ])("[보안] %s is refused, without what was written", (_name, value) => {
    expect(
      reasonOf(() => loadSecretKey({ [SECRET_KEY_SETTING]: value }), value),
    ).toBe("master_key_invalid");
    expect(
      reasonOf(
        () =>
          loadSecretKey(
            { [SECRET_KEY_FILE_SETTING]: "/k" },
            files({ "/k": value }),
          ),
        value,
      ),
    ).toBe("master_key_invalid");
  });

  test("no key, or an empty one, is refused by the setting's name", () => {
    for (const env of [{}, { [SECRET_KEY_SETTING]: "" }]) {
      expect(() => loadSecretKey(env)).toThrow(
        `${SECRET_KEY_SETTING} is required`,
      );
    }
  });
});

describe("the key from a file", () => {
  test("the file alone, with or without its trailing newline, gives the key", () => {
    for (const newline of ["", "\n", "\r\n"]) {
      const from = (text: string) =>
        loadSecretKey(
          { [SECRET_KEY_FILE_SETTING]: "/run/secrets/k" },
          files({ "/run/secrets/k": `${text}${newline}` }),
        );
      expect(holds(from(HEX), HEX)).toBe(true);
      expect(from(ADDRESS)).toEqual({ kind: "service", ref: ADDRESS });
    }
  });

  test("both settings agreeing is the same key; differing is master_key_mismatch", () => {
    const load = (value: string, file: string) =>
      loadSecretKey(
        { [SECRET_KEY_SETTING]: value, [SECRET_KEY_FILE_SETTING]: "/k" },
        files({ "/k": file }),
      );
    expect(holds(load(HEX, HEX), HEX)).toBe(true);
    // The same key in upper case in one place and lower case in the other.
    expect(holds(load(HEX.toUpperCase(), HEX), HEX)).toBe(true);
    expect(load(ADDRESS, ADDRESS)).toEqual({ kind: "service", ref: ADDRESS });
    for (const [value, file] of [
      [OTHER_HEX, HEX],
      [ADDRESS, HEX],
      [HEX, ADDRESS],
      [ADDRESS, fakeKeyRef()],
    ] as const) {
      expect(reasonOf(() => load(value, file), ADDRESS)).toBe(
        "master_key_mismatch",
      );
    }
  });

  test("an unreadable or empty file is master_key_missing", () => {
    const read = files({ "/empty": "\n" });
    for (const env of [
      { [SECRET_KEY_FILE_SETTING]: "/none" },
      { [SECRET_KEY_FILE_SETTING]: "/empty" },
      // Compose passes an unset variable through as empty.
      { [SECRET_KEY_SETTING]: "", [SECRET_KEY_FILE_SETTING]: "" },
    ]) {
      expect(reasonOf(() => loadSecretKey(env, read))).toBe(
        "master_key_missing",
      );
    }
  });
});

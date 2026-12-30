import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { accountIdOf, listedIdOf } from "./company-account-id.ts";

const tenant = randomUUID();
const ENTRA = [
  `https://login.microsoftonline.com/${tenant}/v2.0`,
  `https://login.microsoftonline.us/${tenant}/v2.0`,
  `https://login.partner.microsoftonline.cn/${tenant}/v2.0`,
];
const OTHERS = [
  "https://acme.onelogin.com/oidc/2",
  `https://login.microsoftonline.com.example.invalid/${tenant}/v2.0`,
  `https://example.invalid/login.microsoftonline.com/${tenant}`,
  "not an address",
];

describe("the account's id beside a sign-in's subject", () => {
  test.each(ENTRA)("is the oid of %s", (issuer) => {
    const oid = randomUUID();
    expect(accountIdOf(issuer, { sub: "s", oid })).toBe(oid);
    expect(accountIdOf(issuer, { sub: "s" })).toBeNull();
    expect(accountIdOf(issuer, { sub: "s", oid: 7 })).toBeNull();
  });

  test.each(OTHERS)("is never the oid of %s", (issuer) => {
    expect(accountIdOf(issuer, { sub: "s", oid: randomUUID() })).toBeNull();
  });
});

describe("the id a list has for an account", () => {
  test("at Entra ID only one of its own form is one", () => {
    const [entra = ""] = ENTRA;
    for (const id of [randomUUID(), randomUUID().toUpperCase()]) {
      expect(listedIdOf(entra, id)).toBe(id);
    }
    expect(listedIdOf(entra, "kim")).toBeNull();
    expect(listedIdOf(entra, null)).toBeNull();
  });

  test("elsewhere any is, and none is not", () => {
    const [other = ""] = OTHERS;
    expect(listedIdOf(other, "38719204")).toBe("38719204");
    expect(listedIdOf(other, null)).toBeNull();
  });
});

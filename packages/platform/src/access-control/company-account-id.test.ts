import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { accountIdOf, signInShowsId } from "./company-account-id.ts";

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

describe("whether a sign-in may show the id a list has", () => {
  test("at Entra ID only an id of its own form is one", () => {
    const [entra = ""] = ENTRA;
    expect(signInShowsId(entra, randomUUID())).toBe(true);
    expect(signInShowsId(entra, randomUUID().toUpperCase())).toBe(true);
    expect(signInShowsId(entra, "kim")).toBe(false);
    expect(signInShowsId(entra, null)).toBe(false);
  });

  test("elsewhere any id may be, and none is not", () => {
    const [other = ""] = OTHERS;
    expect(signInShowsId(other, "38719204")).toBe(true);
    expect(signInShowsId(other, null)).toBe(false);
  });
});

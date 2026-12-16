import { describe, expect, test } from "bun:test";
import {
  API_KEY_BLANK_EXPIRY_DAYS,
  apiKeyExpiry,
  CREDENTIAL_LIFETIME_DEFAULT_DAYS,
  credentialLifetimesSchema,
  updateCredentialLifetimesRequestSchema,
} from "./credential-lifetimes.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-16T00:00:00.000Z");
const daysOut = (days: number) => new Date(now.getTime() + days * DAY_MS);

describe("the expiry a key gets when it is issued", () => {
  test("a blank expiry is filled with 90 days, or the kind's maximum when that is shorter", () => {
    expect(API_KEY_BLANK_EXPIRY_DAYS).toBe(90);
    expect(apiKeyExpiry({ requested: null, maxDays: 365, now })).toEqual({
      expiresAt: daysOut(90),
    });
    expect(apiKeyExpiry({ requested: null, maxDays: 90, now })).toEqual({
      expiresAt: daysOut(90),
    });
    expect(apiKeyExpiry({ requested: null, maxDays: 30, now })).toEqual({
      expiresAt: daysOut(30),
    });
    expect(apiKeyExpiry({ requested: null, maxDays: 1, now })).toEqual({
      expiresAt: daysOut(1),
    });
  });

  test("an expiry beyond the kind's maximum is refused, and one at the maximum stands", () => {
    const atMaximum = daysOut(365);
    expect(apiKeyExpiry({ requested: atMaximum, maxDays: 365, now })).toEqual({
      expiresAt: atMaximum,
    });
    expect(
      apiKeyExpiry({
        requested: new Date(atMaximum.getTime() + 1),
        maxDays: 365,
        now,
      }),
    ).toEqual({ beyondMaxDays: 365 });
    // Longer than the blank fill and inside the maximum: what was asked for.
    expect(
      apiKeyExpiry({ requested: daysOut(200), maxDays: 365, now }),
    ).toEqual({ expiresAt: daysOut(200) });
    expect(apiKeyExpiry({ requested: daysOut(31), maxDays: 30, now })).toEqual({
      beyondMaxDays: 30,
    });
  });

  test("with no maximum, a blank expiry stays blank and any expiry stands", () => {
    expect(apiKeyExpiry({ requested: null, maxDays: null, now })).toEqual({
      expiresAt: null,
    });
    expect(
      apiKeyExpiry({ requested: daysOut(5000), maxDays: null, now }),
    ).toEqual({ expiresAt: daysOut(5000) });
  });
});

describe("the lifetimes an admin may save", () => {
  test("the defaults are a sign-in's 90 days, a key's 365 and the organization admin key's 90", () => {
    expect(CREDENTIAL_LIFETIME_DEFAULT_DAYS).toEqual({
      web_session_max_days: 90,
      personal_key_max_days: 365,
      agent_key_max_days: 365,
      operator_key_max_days: 365,
      org_admin_key_max_days: 90,
    });
    expect(
      credentialLifetimesSchema.parse(CREDENTIAL_LIFETIME_DEFAULT_DAYS),
    ).toEqual(CREDENTIAL_LIFETIME_DEFAULT_DAYS);
  });

  test("the organization admin key lifetime cannot be set to no maximum", () => {
    const save = (body: unknown) =>
      updateCredentialLifetimesRequestSchema.safeParse(body).success;
    for (const kind of [
      "web_session_max_days",
      "personal_key_max_days",
      "agent_key_max_days",
      "operator_key_max_days",
    ]) {
      expect(save({ [kind]: null }), kind).toBe(true);
    }
    expect(save({ org_admin_key_max_days: null })).toBe(false);
    expect(save({ org_admin_key_max_days: 365 })).toBe(true);
    expect(
      credentialLifetimesSchema.safeParse({
        ...CREDENTIAL_LIFETIME_DEFAULT_DAYS,
        org_admin_key_max_days: null,
      }).success,
    ).toBe(false);
  });

  test("a kind takes 1 to 365 whole days, and a change names at least one kind it knows", () => {
    const save = (body: unknown) =>
      updateCredentialLifetimesRequestSchema.safeParse(body).success;
    expect(save({ web_session_max_days: 1 })).toBe(true);
    expect(save({ web_session_max_days: 365 })).toBe(true);
    expect(save({ web_session_max_days: 0 })).toBe(false);
    expect(save({ web_session_max_days: 366 })).toBe(false);
    expect(save({ web_session_max_days: 1.5 })).toBe(false);
    expect(save({ web_session_max_days: "90" })).toBe(false);
    expect(save({})).toBe(false);
    expect(save({ api_key_max_days: 90 })).toBe(false);
  });
});

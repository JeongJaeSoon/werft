import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  CREDENTIAL_LIFETIME_DEFAULT_DAYS,
  credentialLifetimesResponseSchema,
  type LoginSettingsView,
  loginSettingsResponseSchema,
  updateCredentialLifetimesResponseSchema,
  updateLoginSettingsResponseSchema,
} from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import type { LoginSettingsAdmin } from "../../login-settings.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerLoginSettingsRoutes } from "./login-settings.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/login-settings.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const OWNER = "019a0000-0000-7000-8000-0000000000c1";
const PATH = "/v1/login-settings";

const SETTINGS: LoginSettingsView = {
  password_login: "emergency_only",
  emergency_admin: {
    user_id: OWNER,
    email: "owner@example.com",
    display_name: "Owner",
    eligible: true,
  },
  enabled_providers: 2,
};
const READ = {
  settings: SETTINGS,
  emergency_admin_candidates: [
    { user_id: OWNER, email: "owner@example.com", display_name: "Owner" },
  ],
  caller_has_provider_account: false,
};

function request(
  admin: Partial<LoginSettingsAdmin>,
  method: "GET" | "PATCH",
  body?: unknown,
  path = PATH,
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerLoginSettingsRoutes(router, admin as LoginSettingsAdmin),
  }).request(path, {
    method,
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const refusing =
  (code: string, details: Record<string, unknown> = {}) =>
  async () => {
    throw new SessionServiceError(code as never, "no", undefined, details);
  };

describe("sign-in settings routes", () => {
  test("GET answers the settings the service reads for the caller", async () => {
    const callers: unknown[] = [];
    const response = await request(
      {
        read: async (caller) => {
          callers.push(caller.ownerId);
          return READ;
        },
      },
      "GET",
    );
    expect(response.status).toBe(200);
    expect(loginSettingsResponseSchema.parse(await response.json())).toEqual(
      READ,
    );
    expect(callers).toEqual([WORKSPACE]);
  });

  test("PATCH hands the service the one change and answers what it ended", async () => {
    for (const change of [
      { password_login: "emergency_only" },
      { password_login: "on" },
      { emergency_admin_user_id: OWNER },
    ]) {
      const asked: unknown[] = [];
      const response = await request(
        {
          change: async (_caller, body) => {
            asked.push(body);
            return { settings: SETTINGS, sessions_revoked: 4 };
          },
        },
        "PATCH",
        change,
      );
      expect(response.status).toBe(200);
      expect(
        updateLoginSettingsResponseSchema.parse(await response.json()),
      ).toEqual({ settings: SETTINGS, sessions_revoked: 4 });
      expect(asked).toEqual([change]);
    }
  });

  for (const invalid of [
    {},
    { password_login: "off" },
    { password_login: "on", emergency_admin_user_id: OWNER },
    { emergency_admin_user_id: "not-a-uuid" },
    { emergency_admin_user_id: null },
    { password_login: "on", extra: 1 },
  ]) {
    test(`PATCH refuses ${JSON.stringify(invalid)} before the service`, async () => {
      let called = false;
      const response = await request(
        {
          change: async () => {
            called = true;
            return { settings: SETTINGS, sessions_revoked: 0 };
          },
        },
        "PATCH",
        invalid,
      );
      expect(response.status).toBe(400);
      expect(called).toBe(false);
    });
  }

  for (const [method, service] of [
    ["GET", "read"],
    ["PATCH", "change"],
  ] as const) {
    test(`${method} answers 403 when the service refuses the caller`, async () => {
      const response = await request(
        { [service]: refusing("FORBIDDEN", { reason_code: "role" }) },
        method,
        method === "PATCH" ? { password_login: "on" } : undefined,
      );
      expect(response.status).toBe(403);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe("FORBIDDEN");
    });
  }

  for (const reason of [
    "no_provider",
    "no_emergency_admin",
    "locks_out_actor",
    "not_eligible",
  ]) {
    test(`PATCH answers 409 with reason_code ${reason} when the change is refused`, async () => {
      const response = await request(
        { change: refusing("REVISION_CONFLICT", { reason_code: reason }) },
        "PATCH",
        { password_login: "emergency_only" },
      );
      expect(response.status).toBe(409);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe("REVISION_CONFLICT");
      // What tells the screen which refusal this is travels with it.
      expect(error.details).toMatchObject({ reason_code: reason });
    });
  }
});

describe("credential lifetime routes", () => {
  const LIFETIMES_PATH = "/v1/credential-lifetimes";
  const LIFETIMES = { ...CREDENTIAL_LIFETIME_DEFAULT_DAYS };
  const RECEIPT = crypto.randomUUID();

  test("GET answers the lifetimes the service reads for the caller", async () => {
    const callers: unknown[] = [];
    const response = await request(
      {
        readLifetimes: async (caller) => {
          callers.push(caller.ownerId);
          return { lifetimes: { ...LIFETIMES, agent_key_max_days: null } };
        },
      },
      "GET",
      undefined,
      LIFETIMES_PATH,
    );
    expect(response.status).toBe(200);
    expect(
      credentialLifetimesResponseSchema.parse(await response.json()),
    ).toEqual({ lifetimes: { ...LIFETIMES, agent_key_max_days: null } });
    expect(callers).toEqual([WORKSPACE]);
  });

  test("PATCH hands the service the kinds named and answers every kind with the receipt", async () => {
    for (const change of [
      { web_session_max_days: 30 },
      { personal_key_max_days: null, operator_key_max_days: 1 },
      {
        web_session_max_days: 365,
        personal_key_max_days: 365,
        agent_key_max_days: null,
        operator_key_max_days: null,
        org_admin_key_max_days: 1,
      },
    ]) {
      const asked: unknown[] = [];
      const answer = { lifetimes: LIFETIMES, receipt_id: RECEIPT };
      const response = await request(
        {
          changeLifetimes: async (_caller, body) => {
            asked.push(body);
            return answer;
          },
        },
        "PATCH",
        change,
        LIFETIMES_PATH,
      );
      expect(response.status).toBe(200);
      expect(
        updateCredentialLifetimesResponseSchema.parse(await response.json()),
      ).toEqual(answer);
      expect(asked).toEqual([change]);
    }
  });

  for (const invalid of [
    {},
    // The key that calls the admin API on no person's behalf always ends.
    { org_admin_key_max_days: null },
    { web_session_max_days: 0 },
    { agent_key_max_days: 366 },
    { personal_key_max_days: 1.5 },
    { operator_key_max_days: "90" },
    { web_session_max_days: 30, extra: 1 },
  ]) {
    test(`PATCH refuses ${JSON.stringify(invalid)} before the service`, async () => {
      let called = false;
      const response = await request(
        {
          changeLifetimes: async () => {
            called = true;
            return { lifetimes: LIFETIMES, receipt_id: RECEIPT };
          },
        },
        "PATCH",
        invalid,
        LIFETIMES_PATH,
      );
      expect(response.status).toBe(400);
      expect(called).toBe(false);
    });
  }

  for (const [method, service] of [
    ["GET", "readLifetimes"],
    ["PATCH", "changeLifetimes"],
  ] as const) {
    test(`${method} answers 403 when the service refuses the caller`, async () => {
      const response = await request(
        { [service]: refusing("FORBIDDEN", { reason_code: "role" }) },
        method,
        method === "PATCH" ? { web_session_max_days: 30 } : undefined,
        LIFETIMES_PATH,
      );
      expect(response.status).toBe(403);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe("FORBIDDEN");
    });
  }
});

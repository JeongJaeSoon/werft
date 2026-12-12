import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  retrySlackEventsUpdatesResponseSchema,
  type SlackEventsUpdate,
  type SlackSettings,
  slackSettingsSchema,
  updateSlackSettingsResponseSchema,
} from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import type { SlackSettingsAdmin } from "../../slack-settings.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSlackSettingsRoutes } from "./slack-settings.ts";

const createApiApp = recordRouteErrors("routes/surface/slack-settings.test.ts");

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const PATH = "/v1/slack-settings";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";

const FAILED: SlackEventsUpdate = {
  slack_app_id: "019a0000-0000-7000-8000-0000000000b1",
  agent_id: "019a0000-0000-7000-8000-0000000000c1",
  name: "Release notes",
  outcome: "failed",
  reason_code: "config_token_inactive",
};

const SETTINGS: SlackSettings = {
  events_public_url: "https://events.example.test/in",
  computed_events_base: "https://werft.example.test",
  events_url_template:
    "https://events.example.test/in/v1/slack/events/{agent_id}",
};

function request(
  admin: Partial<SlackSettingsAdmin>,
  method: "GET" | "PUT" | "POST",
  body?: unknown,
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerSlackSettingsRoutes(router, admin as SlackSettingsAdmin),
  }).request(method === "POST" ? `${PATH}/retry` : PATH, {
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

describe("Slack settings routes", () => {
  test("GET answers the settings the service reads for the caller", async () => {
    const callers: unknown[] = [];
    const response = await request(
      {
        read: async (caller) => {
          callers.push(caller.ownerId);
          return SETTINGS;
        },
      },
      "GET",
    );
    expect(response.status).toBe(200);
    expect(slackSettingsSchema.parse(await response.json())).toEqual(SETTINGS);
    expect(callers).toEqual([WORKSPACE]);
  });

  test("PUT hands the service the address, or null to clear it", async () => {
    for (const body of [
      { events_public_url: "https://events.example.test/in" },
      { events_public_url: null },
    ]) {
      const asked: unknown[] = [];
      const response = await request(
        {
          change: async (_caller, change) => {
            asked.push(change);
            return { ...SETTINGS, receipt_id: RECEIPT, updates: [FAILED] };
          },
        },
        "PUT",
        body,
      );
      expect(response.status).toBe(200);
      expect(
        updateSlackSettingsResponseSchema.parse(await response.json()),
      ).toEqual({ ...SETTINGS, receipt_id: RECEIPT, updates: [FAILED] });
      expect(asked).toEqual([body]);
    }
  });

  for (const invalid of [
    {},
    { events_public_url: 1 },
    { events_public_url: "https://events.example.test", extra: 1 },
    { events_public_url: `https://e.test/${"a".repeat(2048)}` },
  ]) {
    test(`PUT refuses ${JSON.stringify(invalid).slice(0, 60)} before the service`, async () => {
      let called = false;
      const response = await request(
        {
          change: async () => {
            called = true;
            return { ...SETTINGS, updates: [] };
          },
        },
        "PUT",
        invalid,
      );
      expect(response.status).toBe(400);
      expect(called).toBe(false);
    });
  }

  test("PUT answers 400 with reason_code events_url_invalid when the service refuses the address", async () => {
    const response = await request(
      {
        change: refusing("BAD_REQUEST", { reason_code: "events_url_invalid" }),
      },
      "PUT",
      { events_public_url: "http://events.example.test" },
    );
    expect(response.status).toBe(400);
    const { error } = apiErrorResponseSchema.parse(await response.json());
    expect(error.details).toMatchObject({ reason_code: "events_url_invalid" });
  });

  test("POST retry hands the service the app ids and answers per app", async () => {
    const asked: unknown[] = [];
    const response = await request(
      {
        retry: async (_caller, body) => {
          asked.push(body);
          return { updates: [FAILED] };
        },
      },
      "POST",
      { slack_app_ids: [FAILED.slack_app_id] },
    );
    expect(response.status).toBe(200);
    expect(
      retrySlackEventsUpdatesResponseSchema.parse(await response.json()),
    ).toEqual({ updates: [FAILED] });
    expect(asked).toEqual([{ slack_app_ids: [FAILED.slack_app_id] }]);
  });

  for (const invalid of [
    {},
    { slack_app_ids: [] },
    { slack_app_ids: ["not-a-uuid"] },
    { slack_app_ids: Array(101).fill(FAILED.slack_app_id) },
  ]) {
    test(`POST retry refuses ${JSON.stringify(invalid).slice(0, 60)} before the service`, async () => {
      let called = false;
      const response = await request(
        {
          retry: async () => {
            called = true;
            return { updates: [] };
          },
        },
        "POST",
        invalid,
      );
      expect(response.status).toBe(400);
      expect(called).toBe(false);
    });
  }

  for (const [method, service] of [
    ["GET", "read"],
    ["PUT", "change"],
    ["POST", "retry"],
  ] as const) {
    test(`${method} answers 403 when the service refuses the caller`, async () => {
      const response = await request(
        { [service]: refusing("FORBIDDEN", { reason_code: "role" }) },
        method,
        method === "PUT"
          ? { events_public_url: null }
          : method === "POST"
            ? { slack_app_ids: [FAILED.slack_app_id] }
            : undefined,
      );
      expect(response.status).toBe(403);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe("FORBIDDEN");
    });
  }
});

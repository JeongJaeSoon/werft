import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  INSTALLATION_CONFIG,
  type InstallationConfig,
  installationConfigSchema,
  updateInstallationConfigResponseSchema,
} from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import type { InstallationConfigAdmin } from "../../installation-config.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerInstallationConfigRoutes } from "./installation-config.ts";

const createApiApp = recordRouteErrors(
  "routes/limits/installation-config.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const PATH = "/v1/installation-config";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";

const unsaved = <T>(value: T) => ({
  value,
  default: value,
  saved: false,
  blocked: false,
});

const CONFIG: InstallationConfig = {
  pending_request_ttl_sec: {
    value: 3600,
    default: 1800,
    saved: true,
    blocked: false,
  },
  storage_limit_bytes: unsaved(1_073_741_824),
  session_cost_limit_usd: {
    value: 25,
    default: 25,
    saved: false,
    blocked: true,
  },
  session_token_limit: unsaved(0),
  workspace_enforce: unsaved("warn" as const),
  max_turn_seconds: unsaved(3600),
  provider_max_retries: unsaved(2),
  worker_idle_sec: unsaved(INSTALLATION_CONFIG.worker_idle_sec.default),
  session_archive_after_days: unsaved(180),
  session_archive_dry_run: unsaved(true),
  audit_export_enabled: unsaved(false),
  checkpoint_gc_dry_run: unsaved(false),
  reconciler_dry_run: unsaved(false),
  session_cleanup_after_days: unsaved(0),
  workspace_stopped_ttl_sec: unsaved(86_400),
  workspace_paused_ttl_sec: unsaved(86_400),
  workspace_detached_ttl_sec: unsaved(86_400),
  workspace_gc_min_age_sec: unsaved(3600),
  checkpoint_workspace_limit_bytes: unsaved(10_737_418_240),
  pending_request_park_after_sec: unsaved(300),
  parked_request_ttl_sec: unsaved(604_800),
  slack_events_global_per_minute: unsaved(1000),
  slack_events_agent_per_minute: unsaved(600),
  slack_events_bot_per_minute: unsaved(120),
  slack_close_links: unsaved(true),
  turn_stall_after_sec: unsaved(1800),
  queue_owner_share_percent: unsaved(25),
  queue_slot_hold_sec: unsaved(90),
  warm_seats: unsaved(0),
  queue_long_turn_sec: unsaved(240),
  queue_long_session_sec: unsaved(1200),
  turn_yield_enabled: unsaved(true),
  turn_yield_after_sec: unsaved(900),
  conversation_cells: unsaved(16),
  task_proposal_open_sec: unsaved(86_400),
  task_proposals_closed_per_pass: unsaved(50),
  packages_redirect_hosts: unsaved([] as string[]),
  event_replay_batch_bytes: unsaved(1_048_576),
  trace_content_mode: unsaved("full" as const),
  trace_content_bytes: unsaved(32_768),
  trace_ingest_request_bytes: unsaved(4_194_304),
  trace_ingest_bytes_per_minute: unsaved(33_554_432),
  trace_bytes_per_trace: unsaved(20_971_520),
  slack_input_hold_sec: unsaved(3600),
  slack_task_reply_wait_sec: unsaved(30),
  packages_min_release_age_days: unsaved(7),
  budget_time_zone: unsaved("UTC"),
  slack_channel_kind_check_utc_minute: unsaved(240),
  slack_channel_kind_check_interval_hours: unsaved(24),
  session_archive: { available: false, reason: "unversioned" },
};

function request(
  admin: Partial<InstallationConfigAdmin>,
  method: "GET" | "PATCH",
  body?: unknown,
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerInstallationConfigRoutes(
        router,
        admin as InstallationConfigAdmin,
      ),
  }).request(PATH, {
    method,
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("installation config routes", () => {
  test("GET answers every key the service reads for the caller", async () => {
    const callers: unknown[] = [];
    const response = await request(
      {
        read: async (caller) => {
          callers.push(caller.ownerId);
          return CONFIG;
        },
      },
      "GET",
    );
    expect(response.status).toBe(200);
    expect(installationConfigSchema.parse(await response.json())).toEqual(
      CONFIG,
    );
    expect(callers).toEqual([WORKSPACE]);
  });

  test("PATCH hands the service only the keys sent, an empty body included", async () => {
    for (const body of [
      { pending_request_ttl_sec: 3600 },
      { session_cost_limit_usd: 0.5, session_token_limit: 0 },
      { workspace_enforce: "fail" },
      { session_archive_after_days: 0, session_archive_dry_run: false },
      { session_cleanup_after_days: 30 },
      { session_cleanup_after_days: 3650 },
      { session_cleanup_after_days: 0 },
      { turn_yield_enabled: false, turn_yield_after_sec: 60 },
      { turn_yield_enabled: true, turn_yield_after_sec: 604_800 },
      { conversation_cells: 2 },
      { conversation_cells: 1024 },
      {},
    ]) {
      const asked: unknown[] = [];
      const response = await request(
        {
          change: async (_caller, change) => {
            asked.push(change);
            return { ...CONFIG, receipt_id: RECEIPT };
          },
        },
        "PATCH",
        body,
      );
      expect(response.status).toBe(200);
      expect(
        updateInstallationConfigResponseSchema.parse(await response.json()),
      ).toEqual({ ...CONFIG, receipt_id: RECEIPT });
      expect(asked).toEqual([body]);
    }
  });

  for (const [invalid, path] of [
    [{ pending_request_ttl_sec: 0 }, "pending_request_ttl_sec"],
    [{ pending_request_ttl_sec: 604_801 }, "pending_request_ttl_sec"],
    [{ pending_request_ttl_sec: 1.5 }, "pending_request_ttl_sec"],
    [{ pending_request_ttl_sec: "3600" }, "pending_request_ttl_sec"],
    [{ pending_request_ttl_sec: null }, "pending_request_ttl_sec"],
    [{ storage_limit_bytes: 0 }, "storage_limit_bytes"],
    [{ session_cost_limit_usd: 0 }, "session_cost_limit_usd"],
    [{ session_token_limit: -1 }, "session_token_limit"],
    [{ workspace_enforce: "force" }, "workspace_enforce"],
    [{ session_archive_after_days: 29 }, "session_archive_after_days"],
    [{ session_archive_after_days: 3651 }, "session_archive_after_days"],
    [{ session_archive_dry_run: "false" }, "session_archive_dry_run"],
    [{ session_cleanup_after_days: 29 }, "session_cleanup_after_days"],
    [{ session_cleanup_after_days: 3651 }, "session_cleanup_after_days"],
    [{ session_cleanup_after_days: 30.5 }, "session_cleanup_after_days"],
    [{ session_cleanup_after_days: -1 }, "session_cleanup_after_days"],
    [{ slack_events_global_per_minute: 0 }, "slack_events_global_per_minute"],
    [
      { slack_events_global_per_minute: 100_001 },
      "slack_events_global_per_minute",
    ],
    [{ slack_events_agent_per_minute: 1.5 }, "slack_events_agent_per_minute"],
    [
      { slack_events_agent_per_minute: 100_001 },
      "slack_events_agent_per_minute",
    ],
    [{ slack_events_bot_per_minute: 0 }, "slack_events_bot_per_minute"],
    [{ slack_events_bot_per_minute: "120" }, "slack_events_bot_per_minute"],
    [{ queue_long_turn_sec: 0 }, "queue_long_turn_sec"],
    [{ queue_long_turn_sec: 1.5 }, "queue_long_turn_sec"],
    [{ queue_long_session_sec: 86_401 }, "queue_long_session_sec"],
    [{ queue_long_session_sec: "1800" }, "queue_long_session_sec"],
    [{ turn_yield_enabled: "true" }, "turn_yield_enabled"],
    [{ turn_yield_enabled: 1 }, "turn_yield_enabled"],
    [{ turn_yield_after_sec: 59 }, "turn_yield_after_sec"],
    [{ turn_yield_after_sec: 604_801 }, "turn_yield_after_sec"],
    [{ turn_yield_after_sec: 1.5 }, "turn_yield_after_sec"],
    [{ turn_yield_after_sec: "1800" }, "turn_yield_after_sec"],
    [{ conversation_cells: 1 }, "conversation_cells"],
    [{ conversation_cells: 1025 }, "conversation_cells"],
    [{ conversation_cells: 8.5 }, "conversation_cells"],
    [{ conversation_cells: "8" }, "conversation_cells"],
    [{ budget_time_zone: "+09:00" }, "budget_time_zone"],
    [{ budget_time_zone: "Asia/Nowhere" }, "budget_time_zone"],
    [{ budget_time_zone: "asia/seoul" }, "budget_time_zone"],
    [
      { slack_channel_kind_check_utc_minute: 1440 },
      "slack_channel_kind_check_utc_minute",
    ],
    [
      { slack_channel_kind_check_interval_hours: 0 },
      "slack_channel_kind_check_interval_hours",
    ],
    [
      { slack_channel_kind_check_interval_hours: 169 },
      "slack_channel_kind_check_interval_hours",
    ],
    // The key it was called before is no longer taken: a saved row under it
    // is read, a request naming it is refused.
    [{ conversation_slots: 8 }, ""],
    // Removed keys are refused like any unknown key, even with a value the
    // release before took.
    [{ queued_input_limit_per_session: 20 }, ""],
    [{ judgment_buffer_limit_per_channel: 100 }, ""],
    [{ queue_long_share_percent: 70 }, ""],
    [{ timed_park_enabled: true }, ""],
    [{ workspace_reuse: false }, ""],
    // Light checkpoints are closed in this build; no setting opens them.
    [{ checkpoint_light_write_enabled: true }, ""],
    // The status is the deployment's, not a setting.
    [{ session_archive: { available: true, reason: null } }, ""],
    // An unknown key is the body's fault, not a key's.
    [{ pending_request_ttl_sec: 60, extra: 1 }, ""],
  ] as const) {
    test(`PATCH refuses ${JSON.stringify(invalid)} before the service`, async () => {
      let called = false;
      const response = await request(
        {
          change: async () => {
            called = true;
            return CONFIG;
          },
        },
        "PATCH",
        invalid,
      );
      expect(response.status).toBe(400);
      expect(called).toBe(false);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe("BAD_REQUEST");
      expect(
        (error.details as { issues: { path: string }[] }).issues.map(
          (issue) => issue.path,
        ),
      ).toEqual([path]);
    });
  }

  for (const [method, service] of [
    ["GET", "read"],
    ["PATCH", "change"],
  ] as const) {
    test(`${method} answers 403 when the service refuses the caller`, async () => {
      const response = await request(
        {
          [service]: async () => {
            throw new SessionServiceError("FORBIDDEN", "no", undefined, {
              reason_code: "role",
            });
          },
        },
        method,
        method === "PATCH" ? {} : undefined,
      );
      expect(response.status).toBe(403);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe("FORBIDDEN");
    });
  }
});

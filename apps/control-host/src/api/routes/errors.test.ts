import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { ApiErrorCode } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  InstallationConfigUnavailableError,
  InvalidCursorError,
  resolveAgentRelease,
  SessionServiceError,
} from "@werft-ai/platform";

import { ApiHttpError, createInternalApiApp } from "../app.ts";
import { buildOpenApiDocument } from "../openapi.ts";
import { mapped } from "./errors.ts";

describe("the variable error a session start can answer", () => {
  test("a name that has no value is 409 VARIABLE_UNRESOLVED, and the details pass through as they are", async () => {
    const details = {
      reason_code: "variable_unresolved",
      agent_id: "019a0000-0000-7000-8000-00000000b0a1",
      receipt_id: "019a0000-0000-7000-8000-00000000c0a1",
      admins: [],
      admin_link: null,
    };
    const error = await mapped(async () => {
      throw new SessionServiceError(
        "VARIABLE_UNRESOLVED",
        "A variable this agent's card declares has no value for it; ask the agent's manager",
        undefined,
        details,
      );
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiHttpError);
    expect(error).toMatchObject({
      status: 409,
      code: "VARIABLE_UNRESOLVED",
      details,
    });
  });
});

describe("a start on a release this build cannot read", () => {
  test("is a 409 that is not worth retrying, with no Retry-After", async () => {
    const id = `sha256:${"3".repeat(64)}`;
    const agentId = "019a0000-0000-7000-8000-00000000b0a1";
    const error = await mapped(() =>
      resolveAgentRelease(
        {
          store: {
            findRelease: async () => ({
              unreadable: { id, reason_code: "policy_pins_unreadable" },
              agent_id: agentId,
            }),
          },
          catalog: { connections: {} },
        },
        "019a0000-0000-7000-8000-000000000001",
        id,
      ),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiHttpError);
    expect(error).toMatchObject({
      status: 409,
      code: "RELEASE_SPEC_UNAVAILABLE",
      retryable: false,
      retryAfterSeconds: undefined,
    });
  });
});

// What a service error answers today, written down byte for byte, so a
// refactor of the error classes and the code table shows any answer it moves.
// A PR that changes an answer on purpose edits the literal here and says so.
const STATUS_TODAY: Record<ApiErrorCode, number> = {
  ACCOUNT_DISABLED: 409,
  MANAGER_SUBJECT_INACTIVE: 409,
  AGENT_IDENTITY_TAKEN: 409,
  AGENT_NOT_ACTIVE: 409,
  AGENT_HAS_MANAGER: 409,
  AGENT_NOT_RUNNABLE: 409,
  ALREADY_EXISTS: 409,
  BACKEND_UNAVAILABLE: 503,
  BAD_REQUEST: 400,
  CATALOG_MISMATCH: 409,
  CHECKPOINT_MOVED: 409,
  CHECKPOINT_UNAVAILABLE: 409,
  CONFIG_TOKEN_INVALID: 409,
  CONTROL_SUPERSEDED: 409,
  CREDENTIAL_REF_IN_USE: 409,
  CREDENTIAL_UNBOUND: 409,
  CURSOR_EXPIRED: 400,
  DECISION_MODEL_REQUIRED: 409,
  ENDPOINT_RETIRED: 410,
  FORBIDDEN: 403,
  GITHUB_APP_CONFLICT: 409,
  GITHUB_LINK_NOT_CONFIGURED: 409,
  GITHUB_REFUSED: 409,
  GITHUB_UNAVAILABLE: 502,
  IDEMPOTENCY_CONFLICT: 409,
  INSTALLATION_SUSPENDED: 409,
  INVITE_EXPIRED: 410,
  INVITE_USED: 409,
  LAST_OWNER: 409,
  LAST_AGENT_MANAGER: 409,
  LAST_TEAM_MANAGER: 409,
  LINK_EXISTS: 409,
  LINK_TAKEN: 409,
  LINK_TEAM_MISMATCH: 409,
  MCP_SERVER_QUOTA_EXCEEDED: 409,
  MEMBER_DISABLED: 409,
  MEMORY_ACCESS_ABOVE_CEILING: 400,
  MEMORY_REVISION_CURRENT: 409,
  NOT_FOUND: 404,
  NO_APPROVER: 409,
  PAUSE_COMMITTING: 409,
  PENDING_REQUESTS_OPEN: 409,
  PRECONDITION_REQUIRED: 428,
  PULL_REQUEST_CLOSED: 409,
  PULL_REQUEST_MERGED: 409,
  PULL_REQUEST_MERGE_BLOCKED: 409,
  PULL_REQUEST_MISSING: 409,
  PUSH_NOT_PUSHED: 409,
  PUSH_REQUEST_DECIDED: 409,
  PUSH_REQUEST_OPEN: 409,
  PUSH_REQUEST_RESOLVED: 409,
  PUSH_SOURCE_MISSING: 409,
  RATE_LIMITED: 429,
  RECOVERY_REQUIRED: 409,
  RELEASE_SPEC_UNAVAILABLE: 409,
  REQUEST_EXPIRED: 409,
  REQUEST_STALE: 409,
  REVISION_CONFLICT: 409,
  SCOPE_NOT_GRANTABLE: 403,
  SELF_PROTECTED: 403,
  SESSION_CLOSED: 409,
  SESSION_CLOSING: 409,
  SESSION_PAUSED: 409,
  SESSION_RESUMING: 409,
  SESSION_STOPPED: 409,
  SLACK_APP_CREATING: 409,
  SLACK_APP_GONE: 409,
  SLACK_INSTALL_CONFLICT: 409,
  SLACK_INSTALL_DENIED: 409,
  SLACK_INSTALL_REJECTED: 409,
  SLACK_INSTALL_STATE_INVALID: 409,
  SLACK_LINK_NOT_CONFIGURED: 409,
  SLACK_NOT_INSTALLED: 409,
  SOURCE_DELETED: 409,
  STORAGE_LIMIT_EXCEEDED: 413,
  TEAM_MANAGES_AGENTS: 409,
  TURN_NOT_STARTED: 409,
  UNSUPPORTED_CAPABILITY: 422,
  VARIABLE_UNRESOLVED: 409,
  VERSION_MISMATCH: 412,
  // No service error carries these codes on a /v1 route: they are answered
  // elsewhere (a status written where the error is made, the app itself) or
  // made nowhere. Through mapped() they answer the code table's status.
  BOOTSTRAP_DONE: 409,
  BUDGET_EXCEEDED: 403,
  INTERNAL_ERROR: 500,
  LAUNCH_FAILED: 409,
  LEASE_EXPIRED: 409,
  LOGIN_LINK_REQUIRED: 409,
  NOT_READY: 503,
  PAYLOAD_TOO_LARGE: 413,
  REQUEST_TIMEOUT: 408,
  STALE_EPOCH: 409,
  UNAUTHORIZED: 401,
  // Session event codes, never an HTTP answer: 500 as before.
  NO_CAPACITY: 500,
  PAUSE_CANCELLED: 500,
  TOOL_CALL_LIMIT: 500,
  WORKER_OWNERSHIP_LOST: 500,
  WORKSPACE_QUOTA_EXCEEDED: 500,
};

const RETRYABLE_TODAY: ReadonlySet<string> = new Set([
  "BACKEND_UNAVAILABLE",
  "NOT_READY",
  "RATE_LIMITED",
  "REQUEST_TIMEOUT",
]);

/** One request through the internal app, so the answer is what onError writes. */
async function answerOf(thrown: () => Promise<unknown>) {
  const sink = new MemoryLogSink();
  const app = createInternalApiApp({
    logger: new StructuredLogger({ sinks: [sink] }),
    registerInternalRoutes(router) {
      router.get("/probe", async (context) => {
        await thrown();
        return context.json({});
      });
    },
  });
  const response = await app.request("/internal/probe");
  const requestId = response.headers.get("X-Request-Id") ?? "";
  const unhandled = sink.records.filter(
    ({ message }) => message === "Unhandled API request error",
  );
  return {
    status: response.status,
    retryAfter: response.headers.get("Retry-After"),
    text: await response.text(),
    requestId,
    unhandled,
    errorNames: unhandled.map(
      ({ fields }) => (fields as { error_name?: unknown }).error_name,
    ),
  };
}

const bodyOf = (
  requestId: string,
  error: {
    code: string;
    message: string;
    retryable: boolean;
    details: unknown;
  },
) =>
  JSON.stringify({
    error: {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      request_id: requestId,
      details: error.details,
    },
  });

describe("the answer to each service error code, pinned byte for byte", () => {
  test("the table names every code once", () => {
    expect(Object.keys(STATUS_TODAY)).toHaveLength(96);
  });

  test.each(Object.entries(STATUS_TODAY))(
    "%s through mapped() answers %d, retryable as the table says, with no Retry-After",
    async (code, status) => {
      const answer = await answerOf(() =>
        mapped(async () => {
          throw new SessionServiceError(code as ApiErrorCode, "pinned");
        }),
      );
      expect(answer.status).toBe(status);
      expect(answer.retryAfter).toBeNull();
      expect(answer.text).toBe(
        bodyOf(answer.requestId, {
          code,
          message: "pinned",
          retryable: RETRYABLE_TODAY.has(code),
          details: null,
        }),
      );
    },
  );

  test("a reason or a case the table names decides retryable, and a case is not in the answer", async () => {
    const said = async (
      details: { reason_code: string } | null,
      retryCase?: "workspace_missing",
    ) => {
      const { text } = await answerOf(() =>
        mapped(async () => {
          throw new SessionServiceError(
            "BACKEND_UNAVAILABLE",
            "pinned",
            undefined,
            details,
            retryCase,
          );
        }),
      );
      const { retryable, details: sent } = JSON.parse(text).error;
      return { retryable, sent };
    };
    expect([
      await said({ reason_code: "secret_store_off" }),
      await said({ reason_code: "installation_hosts_pending" }),
      await said(null, "workspace_missing"),
    ]).toEqual([
      { retryable: false, sent: { reason_code: "secret_store_off" } },
      { retryable: true, sent: { reason_code: "installation_hosts_pending" } },
      { retryable: false, sent: null },
    ]);
  });

  test("a retry the service names sets Retry-After; details pass as they are", async () => {
    const answer = await answerOf(() =>
      mapped(async () => {
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          "pinned",
          { afterSeconds: 7 },
          { reason_code: "pinned_reason" },
        );
      }),
    );
    expect(answer.status).toBe(503);
    expect(answer.retryAfter).toBe("7");
    expect(answer.text).toBe(
      bodyOf(answer.requestId, {
        code: "BACKEND_UNAVAILABLE",
        message: "pinned",
        retryable: true,
        details: { reason_code: "pinned_reason" },
      }),
    );
  });

  test("GITHUB_REFUSED is 403 for a policy reason and 409 for any other", async () => {
    const refusedFor = (reason_code: string) =>
      answerOf(() =>
        mapped(async () => {
          throw new SessionServiceError("GITHUB_REFUSED", "pinned", undefined, {
            reason_code,
          });
        }),
      );
    const policy = await refusedFor("repository_not_allowed");
    const other = await refusedFor("checks_failed");
    expect([policy.status, other.status]).toEqual([403, 409]);
    expect(policy.text).toBe(
      bodyOf(policy.requestId, {
        code: "GITHUB_REFUSED",
        message: "pinned",
        retryable: false,
        details: { reason_code: "repository_not_allowed" },
      }),
    );
  });

  test("an invalid cursor through mapped() is 400 BAD_REQUEST", async () => {
    const answer = await answerOf(() =>
      mapped(async () => {
        throw new InvalidCursorError();
      }),
    );
    expect(answer.status).toBe(400);
    expect(answer.text).toBe(
      bodyOf(answer.requestId, {
        code: "BAD_REQUEST",
        message: "Invalid cursor",
        retryable: false,
        details: null,
      }),
    );
  });

  test("an ApiHttpError answers its own status, retry and details", async () => {
    const answer = await answerOf(async () => {
      throw new ApiHttpError(429, "RATE_LIMITED", "pinned", 3, {
        limit: 1,
      });
    });
    expect(answer.status).toBe(429);
    expect(answer.retryAfter).toBe("3");
    expect(answer.text).toBe(
      bodyOf(answer.requestId, {
        code: "RATE_LIMITED",
        message: "pinned",
        retryable: true,
        details: { limit: 1 },
      }),
    );
  });

  test("unreadable installation settings answer 503 BACKEND_UNAVAILABLE, retryable", async () => {
    const answer = await answerOf(async () => {
      throw new InstallationConfigUnavailableError(null);
    });
    expect(answer.status).toBe(503);
    expect(answer.retryAfter).toBeNull();
    expect(answer.text).toBe(
      bodyOf(answer.requestId, {
        code: "BACKEND_UNAVAILABLE",
        message: "the installation settings could not be read",
        retryable: true,
        details: null,
      }),
    );
  });

  test("a service error a route did not pass through mapped() answers as through it, and is not logged", async () => {
    const answer = await answerOf(async () => {
      throw new SessionServiceError("NOT_FOUND", "pinned");
    });
    expect(answer.status).toBe(404);
    expect(answer.text).toBe(
      bodyOf(answer.requestId, {
        code: "NOT_FOUND",
        message: "pinned",
        retryable: false,
        details: null,
      }),
    );
    expect(answer.errorNames).toEqual([]);
  });

  test("an invalid cursor a route did not pass through mapped() is 400 BAD_REQUEST", async () => {
    const answer = await answerOf(async () => {
      throw new InvalidCursorError();
    });
    expect(answer.status).toBe(400);
    expect(answer.text).toBe(
      bodyOf(answer.requestId, {
        code: "BAD_REQUEST",
        message: "Invalid cursor",
        retryable: false,
        details: null,
      }),
    );
    expect(answer.errorNames).toEqual([]);
  });

  test("any other thrown error is 500 INTERNAL_ERROR, logged by its class name", async () => {
    const answer = await answerOf(async () => {
      throw new TypeError("pinned");
    });
    expect(answer.status).toBe(500);
    expect(answer.text).toBe(
      bodyOf(answer.requestId, {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
        retryable: false,
        details: null,
      }),
    );
    expect(answer.errorNames).toEqual(["TypeError"]);
  });
});

describe("the log line of an unhandled 500", () => {
  // Built while the test runs, so no secret-shaped literal sits in the file.
  const hex = () => randomBytes(16).toString("hex");
  const base64url = () => randomBytes(24).toString("base64url");

  test("carries the error's masked message and kind, and the old fields", async () => {
    const secret = hex();
    const answer = await answerOf(async () => {
      throw new Error(`query failed password=${secret}`);
    });
    expect(answer.unhandled).toHaveLength(1);
    const [record] = answer.unhandled;
    expect(record?.error).toEqual({
      kind: "Error",
      message: "query failed password=[REDACTED]",
    });
    expect(record?.fields).toEqual({
      error_name: "Error",
      method: "GET",
      path: "/internal/probe",
    });
    expect(JSON.stringify(record)).not.toContain(secret);
  });

  test("masks a bearer token in the message and keeps the class as the kind", async () => {
    const token = base64url();
    const answer = await answerOf(async () => {
      throw new TypeError(`Bearer ${token}`);
    });
    const [record] = answer.unhandled;
    expect(record?.error).toEqual({
      kind: "TypeError",
      message: "Bearer [REDACTED]",
    });
    expect(JSON.stringify(record)).not.toContain(token);
  });

  test("leaves the answer as it was: the same 500 body, with nothing of the error in it", async () => {
    const secret = hex();
    const answer = await answerOf(async () => {
      throw new Error(`query failed password=${secret}`);
    });
    expect(answer.status).toBe(500);
    expect(answer.text).toBe(
      bodyOf(answer.requestId, {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
        retryable: false,
        details: null,
      }),
    );
    expect(answer.text).not.toContain(secret);
  });
});

describe("the API reference and the code table", () => {
  test("list each code under the table's status, but for two routes that answer it otherwise", () => {
    const differs = new Set<string>();
    for (const [path, operations] of Object.entries(
      buildOpenApiDocument().paths,
    )) {
      for (const raw of Object.values(operations as object)) {
        const { responses } = raw as {
          responses: Record<
            string,
            {
              content?: {
                "application/json"?: {
                  schema?: {
                    allOf?: Array<{
                      properties?: {
                        error?: {
                          properties?: { code?: { enum?: ApiErrorCode[] } };
                        };
                      };
                    }>;
                  };
                };
              };
            }
          >;
        };
        for (const [status, response] of Object.entries(responses)) {
          if (Number(status) < 400 || status === "500") continue;
          const codes =
            response.content?.["application/json"]?.schema?.allOf?.[1]
              ?.properties?.error?.properties?.code?.enum ?? [];
          for (const code of codes)
            if (String(API_ERROR_DEFINITIONS[code].status) !== status)
              differs.add(
                `${code} ${status}${code === "CURSOR_EXPIRED" ? ` ${path}` : ""}`,
              );
        }
      }
    }
    expect([...differs].sort()).toEqual([
      // The session events stream answers its own expired cursor.
      "CURSOR_EXPIRED 410 /v1/sessions/{id}/events",
      // githubRefusalStatus: a policy refusal.
      "GITHUB_REFUSED 403",
    ]);
  });
});

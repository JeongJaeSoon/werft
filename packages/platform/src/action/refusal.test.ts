import { describe, expect, test } from "bun:test";
import { SessionServiceError } from "../access-control/index.ts";
import { PULL_REQUEST_REFUSAL_ERRORS } from "./ports/pull-requests.ts";
import { pushRefusalError } from "./ports/push-outcome.ts";
import { refusalFromServiceError } from "./refusal.ts";

const err = (code: string, details: unknown = null) =>
  new SessionServiceError(
    code as never,
    "text a model could read",
    undefined,
    details,
  );

describe("refusalFromServiceError, in the order of catalog 5.7", () => {
  test("1. the service's refusal the tool lists wins, with its table row", () => {
    expect(
      refusalFromServiceError(
        "open_pull_request",
        err("PUSH_NOT_PUSHED", { refusal: "not_pushed", receipt_id: "r" }),
      ),
    ).toEqual({
      code: "not_pushed",
      by: "platform",
      retryable: true,
      details: { receipt_id: "r" },
    });
  });

  test("1b. a text refused for a secret keeps its code and the places to mend", () => {
    const places = ["title line 1 (a-rule)"];
    expect(
      refusalFromServiceError(
        "comment_pull_request",
        err("BAD_REQUEST", { refusal: "secret_found", places }),
      ),
    ).toEqual({
      code: "secret_found",
      by: "platform",
      retryable: false,
      details: { places },
    });
  });

  test("1c. what is refused for a secret says how to write a placeholder", () => {
    for (const { message } of [
      pushRefusalError("secret_found"),
      PULL_REQUEST_REFUSAL_ERRORS.secret_found,
    ]) {
      expect(message).toContain("`<your-token>`");
    }
  });

  test("2. else details.reason_code, when the tool lists it", () => {
    expect(
      refusalFromServiceError(
        "attach_repository",
        err("GITHUB_REFUSED", { reason_code: "repository_not_allowed" }),
      ),
    ).toEqual({
      code: "repository_not_allowed",
      by: "policy",
      retryable: false,
      details: { reason_code: "repository_not_allowed" },
    });
    // The pull request's forge failure is GitHub's and can be tried again.
    expect(
      refusalFromServiceError(
        "open_pull_request",
        err("BACKEND_UNAVAILABLE", { refusal: "forge_failed" }),
      ),
    ).toMatchObject({ code: "forge_failed", by: "github", retryable: true });
  });

  test("3. else the service code in lower case", () => {
    expect(
      refusalFromServiceError(
        "dispatch_workflow",
        err("GITHUB_REFUSED", { reason_code: "workflow_not_allowed" }),
      ),
    ).toEqual({
      code: "github_refused",
      by: "policy",
      retryable: false,
      details: { reason_code: "workflow_not_allowed" },
    });
    expect(
      refusalFromServiceError("dispatch_workflow", err("BACKEND_UNAVAILABLE")),
    ).toEqual({ code: "backend_unavailable", by: "github", retryable: true });
    // Before a merge only Werft's own storage is asked.
    expect(
      refusalFromServiceError("merge_pull_request", err("BACKEND_UNAVAILABLE")),
    ).toEqual({ code: "backend_unavailable", by: "platform", retryable: true });
    expect(
      refusalFromServiceError("dispatch_workflow", err("SESSION_STOPPED")),
    ).toEqual({ code: "session_stopped", by: "platform", retryable: false });
  });

  test.each([
    ["merge_off", "policy"],
    ["feature_off", "policy"],
    ["actions_off", "policy"],
    ["review_off", "policy"],
    ["over_workspace_ceiling", "policy"],
    ["repository_not_allowed", "policy"],
    ["github_disabled", "policy"],
    ["not_own_pull_request", "platform"],
    ["session_stopped", "platform"],
    ["agent_deleted", "platform"],
    ["app_permission_missing", "github"],
    ["github_refused", "github"],
    [undefined, "github"],
  ] as const)("github_refused for %s is refused by %s", (reason, by) => {
    expect(
      refusalFromServiceError(
        "merge_pull_request",
        err("GITHUB_REFUSED", {
          refusal: "github_refused",
          reason_code: reason,
        }),
      ),
    ).toMatchObject({ code: "github_refused", by, retryable: false });
  });

  test("a refusal never carries the service's message", () => {
    const refusal = refusalFromServiceError(
      "open_pull_request",
      err("PUSH_NOT_PUSHED", { refusal: "not_pushed" }),
    );
    expect(JSON.stringify(refusal)).not.toContain("text a model could read");
    expect(refusal).not.toHaveProperty("message");
  });
});

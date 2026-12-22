import { describe, expect, test } from "bun:test";
import { INSTALLATION_CONFIG_KEYS } from "@werft-ai/contracts";
import { type AuthorizationPolicy, callerFor } from "./policy.ts";
import { SessionServiceError } from "./service-errors.ts";
import {
  installationConfigActions,
  requireSignInAdmin,
} from "./sign-in-admin.ts";

describe("requireSignInAdmin", () => {
  test("a save of every setting asks for the settings action and the cleanup action", () => {
    expect([...installationConfigActions(INSTALLATION_CONFIG_KEYS)]).toEqual([
      "installation.settings.manage",
      "session_cleanup.manage",
    ]);
    expect(() =>
      installationConfigActions(["max_turn_seconds", "unregistered"]),
    ).toThrow(SessionServiceError);
  });
  test("an API key the policy allows installation.settings.manage, its creator known, is refused as role", async () => {
    const workspaceId = crypto.randomUUID();
    const creatorId = crypto.randomUUID();
    const asked: string[] = [];
    const allowAll: AuthorizationPolicy = {
      authorize: async ({ action }) => {
        asked.push(action);
        return {
          outcome: "allow",
          reason_code: "ok",
          effective_scopes: [],
          policy_version: "test",
          decision_id: crypto.randomUUID(),
        };
      },
    };
    const key = callerFor(
      {
        kind: "api_key",
        id: crypto.randomUUID(),
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: ["sessions:read", "sessions:write"],
      },
      { kind: "api" },
      crypto.randomUUID(),
      { creatorId },
    );
    // Only the principal's kind is left to refuse this caller.
    expect(key.actor?.userId).toBe(creatorId);
    expect(key.actor?.workspaceId).toBe(workspaceId);

    const refused = await requireSignInAdmin(allowAll, key).catch(
      (error: unknown) => error,
    );

    expect(asked).toEqual(["installation.settings.manage"]);
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect((refused as SessionServiceError).code).toBe("FORBIDDEN");
    expect((refused as SessionServiceError).details).toEqual({
      reason_code: "role",
    });
  });
});

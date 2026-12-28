import { expect, test } from "bun:test";
import type { AuthorizationReason } from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import { controlAccess } from "./session-control-access.ts";

test("only a share to view reads as view-only, whoever may still stop the session does, and nothing is recorded", async () => {
  const recorded: unknown[] = [];
  const access = (
    reason_code: AuthorizationReason,
    toStop: AuthorizationReason = reason_code,
  ) =>
    controlAccess(
      {
        async authorize({ resource }, options) {
          recorded.push(options?.record);
          const reason =
            "session_act" in resource && resource.session_act === "stop"
              ? toStop
              : reason_code;
          return {
            outcome: reason === "ok" ? "allow" : "deny",
            reason_code: reason,
            effective_scopes: [],
            policy_version: "test",
            decision_id: crypto.randomUUID(),
          };
        },
      },
      testCaller(crypto.randomUUID()),
      crypto.randomUUID(),
    );
  expect(await access("ok")).toEqual({ controllable: true, view_only: false });
  expect(await access("share_view_only")).toEqual({
    controllable: false,
    view_only: true,
  });
  expect(await access("share_view_only", "ok")).toEqual({
    controllable: true,
    view_only: true,
  });
  for (const other of ["role", "restricted_by_policy", "error"] as const) {
    expect(await access(other, "ok")).toEqual({
      controllable: false,
      view_only: false,
    });
  }
  expect(new Set(recorded)).toEqual(new Set([false]));
});

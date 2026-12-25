import { expect, test } from "bun:test";
import type { AuthorizationReason } from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import { controlAccess } from "./session-control-access.ts";

test("only a share to view reads as view-only, and nothing is recorded", async () => {
  const recorded: unknown[] = [];
  const access = (reason_code: AuthorizationReason) =>
    controlAccess(
      {
        async authorize(_request, options) {
          recorded.push(options?.record);
          return {
            outcome: reason_code === "ok" ? "allow" : "deny",
            reason_code,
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
  for (const other of ["role", "restricted_by_admin", "error"] as const) {
    expect(await access(other)).toEqual({
      controllable: false,
      view_only: false,
    });
  }
  expect(new Set(recorded)).toEqual(new Set([false]));
});

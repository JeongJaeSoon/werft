import {
  type AuthorizationPolicy,
  type Caller,
  wouldDecide,
} from "../access-control/index.ts";

/**
 * For a session's detail: whether its reader may control it, and whether they
 * may only read it. One question answers both: the policy refuses control as
 * `share_view_only` exactly where it refuses input as that. Of a session they
 * may only read, whether they may still stop it. Asked without a record, as
 * the screen asks with every read of the detail.
 */
export async function controlAccess(
  authorization: AuthorizationPolicy,
  caller: Caller,
  sessionId: string,
) {
  const ask = (as: { session_act?: "stop" }) =>
    wouldDecide(authorization, caller, "session.control", {
      kind: "session",
      id: sessionId,
      ...as,
    });
  const decision = await ask({});
  const viewOnly = decision?.reason_code === "share_view_only";
  const judged = viewOnly ? await ask({ session_act: "stop" }) : decision;
  return { controllable: judged?.outcome === "allow", view_only: viewOnly };
}

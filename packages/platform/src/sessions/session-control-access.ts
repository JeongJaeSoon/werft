import {
  type AuthorizationPolicy,
  type Caller,
  wouldDecide,
} from "../access-control/index.ts";

/**
 * For a session's detail: whether its reader may control it, and whether its
 * share lets them only read it. One question answers both: the policy refuses
 * control as `share_view_only` exactly where it refuses input as that. Asked
 * without a record, as the screen asks with every read of the detail.
 */
export async function controlAccess(
  authorization: AuthorizationPolicy,
  caller: Caller,
  sessionId: string,
) {
  const decision = await wouldDecide(authorization, caller, "session.control", {
    kind: "session",
    id: sessionId,
  });
  return {
    controllable: decision?.outcome === "allow",
    view_only: decision?.reason_code === "share_view_only",
  };
}

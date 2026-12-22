import {
  type AuthorizationPolicy,
  type Caller,
  wouldAllow,
} from "../access-control/index.ts";

/**
 * For a session's detail: whether its reader may rename it. Asked without a
 * record, as the screen asks with every read of the detail. An API key never
 * may: the rename route takes a cookie session only, so the policy is not
 * asked for one.
 */
export async function renameAccess(
  authorization: AuthorizationPolicy,
  caller: Caller,
  sessionId: string,
) {
  if (caller.subject.principal?.kind === "api_key") return { renamable: false };
  return {
    renamable: await wouldAllow(authorization, caller, "session.rename", {
      kind: "session",
      id: sessionId,
    }),
  };
}

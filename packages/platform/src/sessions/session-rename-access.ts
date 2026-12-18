import {
  type AuthorizationPolicy,
  type Caller,
  wouldAllow,
} from "../access-control/index.ts";

/**
 * For a session's detail: whether its reader may rename it. Asked without a
 * record, as the screen asks with every read of the detail.
 */
export async function renameAccess(
  authorization: AuthorizationPolicy,
  caller: Caller,
  sessionId: string,
) {
  return {
    renamable: await wouldAllow(authorization, caller, "session.rename", {
      kind: "session",
      id: sessionId,
    }),
  };
}

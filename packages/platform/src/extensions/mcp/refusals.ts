import {
  ACTOR_INACTIVE,
  NOT_FOUND,
  SessionServiceError,
} from "../../access-control/index.ts";
import type { WorkspaceMcpSubject } from "../ports/workspace-mcp-store.ts";
import { WorkspaceMcpRemoteError } from "./remote.ts";

export const refused = (reasonCode: string, message: string) =>
  new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reasonCode,
  });

export const UNCHECKED = () =>
  refused(
    "connection_unchecked",
    "A workspace owner has to connect this server first: its address is not checked in this installation yet",
  );

export const UNSUPPORTED_KIND = () =>
  refused(
    "auth_kind_unsupported",
    "This release does not support the server's authentication; delete the server, or upgrade",
  );

/** A tool the request names under `field` that the save refused. */
export const toolRefused = (
  field: string,
  { outcome, tool }: { outcome: string; tool: string },
) =>
  new SessionServiceError(
    "BAD_REQUEST",
    `${field}.${tool}: ${outcome}`,
    undefined,
    { field: `${field}.${tool}`, reason_code: outcome },
  );

export const WOULD_DISCONNECT = (connections: number) =>
  new SessionServiceError(
    "BAD_REQUEST",
    "This disconnects the connections made with what it takes out",
    undefined,
    { reason_code: "connections_would_disconnect", connections },
  );

/** A refusal from the remote server, by what the owner can do about it. */
function remoteRefusal(error: WorkspaceMcpRemoteError): SessionServiceError {
  if (error.reason === "installation_hosts_pending") {
    // The outbound refusal names no cause. Most often a component is still
    // starting and a second mends it, but a refused database function or a
    // deployment whose proxy addresses are not wired lands here too, and
    // asking again changes nothing there.
    return new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      error.message,
      { afterSeconds: 1 },
      { reason_code: error.reason },
    );
  }
  if (error.reason === "unreachable" || error.reason === "mcp_failed") {
    return new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      error.message,
      undefined,
      {
        reason_code: `mcp_${error.reason === "unreachable" ? "unreachable" : "failed"}`,
      },
    );
  }
  return new SessionServiceError("BAD_REQUEST", error.message, undefined, {
    reason_code: error.reason,
    ...(error.oauthError === null ? {} : { oauth_error: error.oauthError }),
  });
}

/** Asked of a server that takes no credential: a token, OAuth, a disconnect. */
export const NO_CREDENTIAL = () =>
  refused(
    "no_credential",
    "This server takes no credential: there is nothing to set or take out",
  );

const LAYER_OFF_MESSAGES: Record<WorkspaceMcpSubject["kind"], string> = {
  workspace: "This server does not take the workspace's own connection",
  agent: "This server does not take an agent's own connection",
  user: "This server does not take a person's own connection",
};

export const LAYER_OFF = (subject: WorkspaceMcpSubject) =>
  refused("layer_off", LAYER_OFF_MESSAGES[subject.kind]);

export const notDone = (outcome: "not_found" | "actor_inactive") =>
  outcome === "not_found" ? NOT_FOUND() : ACTOR_INACTIVE();

export const CONNECTION_CHANGED = () =>
  refused(
    "connection_changed",
    "The server's connection changed while this was under way; try again",
  );

/** A save over what another person saved since the caller last read it. */
export const SAVED_SINCE = () =>
  new SessionServiceError(
    "VERSION_MISMATCH",
    "Someone else changed these settings since they were read; read them again",
  );

export async function remoteCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof WorkspaceMcpRemoteError) throw remoteRefusal(error);
    throw error;
  }
}

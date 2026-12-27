import { SessionServiceError } from "../../access-control/index.ts";

/**
 * Why the installation's own hosts are not known, where the cause is one a
 * person can act on: the database would not run the function that reads
 * its server's addresses, or what it read could not be made out.
 */
export type InstallationHostsCause =
  | "database_function_refused"
  | "database_addresses_unreadable";

/**
 * The 503 while the installation's hosts are not known: `told` puts the
 * clause that says so in the message, with what was not done. A public
 * endpoint that waits for them as well is `installation_hosts_pending`. Asking again is worth it a second on where
 * nothing names a cause, as a component that is starting or restarting says
 * its addresses within about that; a cause a person must act on is a case of
 * the error table's.
 */
export function installationHostsRefusal(
  judged: {
    problem: "installation_hosts_unavailable" | "installation_hosts_pending";
    cause?: InstallationHostsCause;
  },
  told: (unknown: string) => string,
): SessionServiceError {
  const unknown = unknownClause(judged.cause);
  const message = told(
    judged.problem === "installation_hosts_pending"
      ? `${unknown}, and until they can a public address waits too, as it may be one of them`
      : unknown,
  );
  const details = { reason_code: judged.problem };
  return judged.cause === undefined
    ? new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        `${message}, try again`,
        { afterSeconds: 1 },
        details,
      )
    : new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        message,
        undefined,
        details,
        "installation_hosts_need_person",
      );
}

function unknownClause(cause: InstallationHostsCause | undefined): string {
  if (cause === "database_function_refused") {
    return "this installation's own addresses cannot be told: the database function that reads the database server's addresses was refused, as its owner may not read server files or this role may not run it";
  }
  if (cause === "database_addresses_unreadable") {
    return "this installation's own addresses cannot be told: the database server's addresses could not be read";
  }
  return "this installation's own addresses could not be told just now";
}
